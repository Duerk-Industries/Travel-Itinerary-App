import type { Server } from 'socket.io';
import { ensureUserCanReadTrip, getSessionSecurity, getUserById } from '../db';
import { isSessionCurrent } from '../auth';
import { logError } from '../logger';

/** Check recipients against current database access, including sockets on other replicas when
 * a distributed adapter is configured. A stale subscription never authorizes a delivery. */
export const emitToAuthorizedTripRoom = async (
  io: Server, tripId: string, event: string, payload: unknown,
  audience: 'chat' | 'travelers' | 'followers' = 'chat',
  /** An extra per-person check. Refusing skips this one message; the person stays in the room. */
  maySee?: (userId: string) => Promise<boolean>,
): Promise<void> => {
  const room = audience === 'chat' ? `trip:${tripId}` : `trip:${tripId}:${audience}`;
  try {
    const sockets = await io.in(room).fetchSockets();
    await Promise.all(sockets.map(async socket => {
      try {
        const userId: unknown = socket.data.user?.id;
        if (typeof userId !== 'string' || !userId) { await socket.leave(room); return; }
        const [access, security, user] = await Promise.all([
          ensureUserCanReadTrip(tripId, userId), getSessionSecurity(userId), getUserById(userId),
        ]);
        const issued = socket.data.sessionIssuedAtMs;
        const expires = socket.data.sessionExpiresAtMs;
        const sessionValid = user && (socket.data.user.role ?? 'user') === (user.role ?? 'user') &&
          typeof issued === 'number' && Number.isFinite(issued) && issued > 0 &&
          isSessionCurrent({ iatMs: issued }, security.sessionsValidAfter) &&
          typeof expires === 'number' && Number.isFinite(expires) && expires > Date.now();
        if (!sessionValid) { socket.disconnect(true); return; }
        if (access && (audience !== 'travelers' || access.access === 'member')) {
          if (!maySee || await maySee(userId)) socket.emit(event, payload);
        } else await socket.leave(room);
      } catch (error) {
        logError('[socket] recipient authorization failed', error);
        await socket.leave(room);
      }
    }));
  } catch (error) { logError('[socket] authorized trip broadcast failed', error); }
};

import { emitToAuthorizedTripRoom } from './tripRoomAccess';
/**
 * Socket.IO chat event handler.
 * Manages message send/receive and read-receipt lifecycle for a single socket.
 */
import type { Server, Socket } from 'socket.io';
import { CLIENT_EVENTS, SERVER_EVENTS, APP_ID, initialsForName } from './messaging';
import {
  addTripMessage,
  listTripMessagesPage,
  markMessagesRead,
  countUnreadMessages,
  ensureUserInTrip,
  ensureUserCanReadTrip,
  listChatMentionableUsers,
} from '../db';
import { notify } from '../services/notificationService';

const INITIAL_PAGE_SIZE = 50;
const OLDER_PAGE_SIZE = 50;
import { logError } from '../logger';
import { userJoined, userLeft, heartbeat, presenceList } from './presenceManager';
import { getUserDisplayName } from './userHelper';

export const registerChatHandlers = (io: Server, socket: Socket): void => {
  const user = socket.data.user;

  socket.on(CLIENT_EVENTS.MENTIONABLE_USERS, async (tripId: unknown, reply: unknown) => {
    if (typeof tripId !== 'string' || typeof reply !== 'function') return;
    try {
      const users = await listChatMentionableUsers(tripId, user.id);
      reply({ tripId, users });
    } catch (err) {
      logError('[chat] mention participants failed', err);
      reply({ tripId, users: [], error: 'Unable to load mention suggestions.' });
    }
  });

  // -------------------------------------------------------------------------
  // JOIN_TRIP
  // -------------------------------------------------------------------------
  socket.on(CLIENT_EVENTS.JOIN_TRIP, async (tripId: string) => {
    if (!tripId) return;

    // Authorize: the authenticated socket user must actually belong to the
    // trip's group. Without this check, any logged-in user could join an
    // arbitrary trip's room and read chat history / presence / unread state.
    let membership: { groupId: string } | null = null;
    try {
      membership = await ensureUserInTrip(tripId, user.id) || await ensureUserCanReadTrip(tripId, user.id);
    } catch (err) {
      logError('[chat] ensureUserInTrip failed', err);
    }
    if (!membership) {
      socket.emit(SERVER_EVENTS.ERROR, 'Not authorized to join this trip.');
      return;
    }

    // Leave previous trip room if any
    if (socket.data.tripId && socket.data.tripId !== tripId) {
      const oldTrip = socket.data.tripId;
      socket.leave(`trip:${oldTrip}`);
      userLeft(oldTrip, user.id, (list) => {
        void emitToAuthorizedTripRoom(io, oldTrip, SERVER_EVENTS.PRESENCE_UPDATE, list);
      });
    }

    socket.data.tripId = tripId;
    socket.join(`trip:${tripId}`);

    // Resolve display name (may be in DB)
    const displayName = await getUserDisplayName(user.id, user.email);

    // Update presence
    const presence = userJoined(tripId, user.id, displayName);
    void emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.PRESENCE_UPDATE, presence);

    // Send the most recent page of messages to this socket only. Older
    // messages are fetched on demand via LOAD_OLDER.
    try {
      const page = await listTripMessagesPage(tripId, { limit: INITIAL_PAGE_SIZE });
      socket.emit(SERVER_EVENTS.MESSAGE_HISTORY, page.messages);
      socket.emit(SERVER_EVENTS.MESSAGE_HISTORY_PAGE, {
        tripId,
        messages: page.messages,
        hasMore: page.hasMore,
        initial: true,
      });
    } catch (err) {
      logError('[chat] listTripMessagesPage error', err);
      socket.emit(SERVER_EVENTS.ERROR, 'Unable to load chat history right now.');
      socket.emit(SERVER_EVENTS.MESSAGE_HISTORY, []);
      socket.emit(SERVER_EVENTS.MESSAGE_HISTORY_PAGE, {
        tripId,
        messages: [],
        hasMore: false,
        initial: true,
      });
    }

    // Send current unread count
    try {
      const unread = await countUnreadMessages(tripId, user.id);
      socket.emit(SERVER_EVENTS.UNREAD_COUNT, { tripId, count: unread });
    } catch {
      // non-fatal
    }
  });

  // -------------------------------------------------------------------------
  // LEAVE_TRIP
  // -------------------------------------------------------------------------
  socket.on(CLIENT_EVENTS.LEAVE_TRIP, (tripId: string) => {
    if (!tripId) return;
    socket.leave(`trip:${tripId}`);
    if (socket.data.tripId === tripId) socket.data.tripId = undefined;
    userLeft(tripId, user.id, (list) => {
      void emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.PRESENCE_UPDATE, list);
    });
  });

  // -------------------------------------------------------------------------
  // LOAD_OLDER
  // -------------------------------------------------------------------------
  socket.on(
    CLIENT_EVENTS.LOAD_OLDER,
    async (payload: { tripId: string; beforeId?: string; limit?: number }) => {
      const { tripId, beforeId, limit } = payload ?? {};
      if (!tripId) return;
      // Only serve history for a room the socket has joined.
      if (socket.data.tripId !== tripId) return;
      try {
        if (!(await ensureUserCanReadTrip(tripId, user.id))) {
          socket.leave(`trip:${tripId}`);
          socket.data.tripId = undefined;
          return;
        }
        const page = await listTripMessagesPage(tripId, {
          beforeId,
          limit: Math.max(1, Math.min(limit ?? OLDER_PAGE_SIZE, 200)),
        });
        socket.emit(SERVER_EVENTS.MESSAGE_HISTORY_PAGE, {
          tripId,
          messages: page.messages,
          hasMore: page.hasMore,
          beforeId: beforeId ?? null,
          initial: false,
        });
      } catch (err) {
        logError('[chat] listTripMessagesPage older error', err);
        socket.emit(SERVER_EVENTS.MESSAGE_HISTORY_PAGE, {
          tripId,
          messages: [],
          hasMore: false,
          beforeId: beforeId ?? null,
          initial: false,
        });
      }
    },
  );

  // -------------------------------------------------------------------------
  // SEND_MESSAGE
  // -------------------------------------------------------------------------
  socket.on(
    CLIENT_EVENTS.SEND_MESSAGE,
    async (payload: { tripId: string; body: string; mentions?: unknown }) => {
      const { tripId, body } = payload ?? {};
      if (typeof tripId !== 'string' || typeof body !== 'string' || !body.trim() || body.length > 2000) return;

      // Defense-in-depth: re-check trip membership at write time so a stale
      // socket.data.tripId (or a future regression in JOIN_TRIP) can't
      // produce unauthorized writes.
      try {
        const membership = await ensureUserInTrip(tripId, user.id);
        if (!membership) {
          socket.emit(SERVER_EVENTS.ERROR, 'Not authorized to post in this trip.');
          return;
        }
      } catch (err) {
        logError('[chat] ensureUserInTrip failed (send)', err);
        return;
      }

      const displayName = await getUserDisplayName(user.id, user.email);
      const initials = initialsForName(displayName);

      try {
        const saved = await addTripMessage({
          appId: APP_ID,
          tripId,
          senderId: user.id,
          senderName: displayName,
          senderInitials: initials,
          body: body.trim(),
        });

        // Broadcast to all members of the trip room (including sender)
        void emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.NEW_MESSAGE, saved);
        // Resolve supplied identities against current trip access; never trust recipient IDs.
        const groupMentions = new Set([...body.matchAll(/(?:^|\s)@(all|travelers)(?![\p{L}\p{N}_-])/giu)].map(match => match[1].toLowerCase()));
        if (groupMentions.size || (Array.isArray(payload.mentions) && payload.mentions.length)) {
          try {
            const requested = new Set(Array.isArray(payload.mentions) ? payload.mentions.filter((id): id is string => typeof id === 'string').slice(0, 50) : []);
            const candidates = await listChatMentionableUsers(tripId, user.id);
            const userIds = [...new Set(candidates.filter(candidate => candidate.userId !== user.id && (
              groupMentions.has('all') || (groupMentions.has('travelers') && candidate.role === 'traveler') ||
              (requested.has(candidate.userId) && body.includes(`@${candidate.displayName}`))
            )).map(candidate => candidate.userId))];
            await notify({ userIds, category: 'chat_mention', tripId, actorUserId: user.id,
              title: `${displayName} mentioned you in Trip Chat`, body: saved.body,
              payload: { messageId: saved.id }, dedupeKey: `chat:${saved.id}:mention` });
          } catch (err) { logError('[chat] mention notification failed', err); }
        }
        // Closed chat panels do not subscribe to NEW_MESSAGE. Publish the
        // authoritative unread count to each recipient's sessions as well.
        try {
          const viewers = await io.in(`trip:${tripId}`).fetchSockets();
          const recipients = new Set<string>(viewers.flatMap(viewer => {
            const id: unknown = viewer.data.user?.id;
            return typeof id === 'string' && id !== user.id ? [id] : [];
          }));
          await Promise.all([...recipients].map(async recipientId => {
            if (!(await ensureUserCanReadTrip(tripId, recipientId))) return;
            const count = await countUnreadMessages(tripId, recipientId);
            io.to(`user:${recipientId}`).emit(SERVER_EVENTS.UNREAD_COUNT, { tripId, count });
          }));
        } catch (err) {
          logError('[chat] unread count refresh failed', err);
        }
      } catch (err) {
        logError('[chat] addTripMessage error', err);
        socket.emit(SERVER_EVENTS.ERROR, 'Failed to send message');
      }
    },
  );

  // -------------------------------------------------------------------------
  // MARK_READ
  // -------------------------------------------------------------------------
  socket.on(
    CLIENT_EVENTS.MARK_READ,
    async (payload: { tripId: string; messageId: string }) => {
      const { tripId, messageId } = payload ?? {};
      if (!tripId || !messageId) return;

      // Same defense-in-depth as SEND_MESSAGE: don't trust socket.data.
      try {
        const membership = await ensureUserInTrip(tripId, user.id) || await ensureUserCanReadTrip(tripId, user.id);
        if (!membership) return;
      } catch (err) {
        logError('[chat] ensureUserInTrip failed (mark-read)', err);
        return;
      }

      try {
        await markMessagesRead(tripId, user.id, messageId);
        // Broadcast updated read receipt to the room
        void emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.READ_RECEIPT, {
          messageId,
          userId: user.id,
        });
        // Send updated unread count to the reader only
        const unread = await countUnreadMessages(tripId, user.id);
        socket.emit(SERVER_EVENTS.UNREAD_COUNT, { tripId, count: unread });
      } catch (err) {
        logError('[chat] markMessagesRead error', err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // HEARTBEAT
  // -------------------------------------------------------------------------
  socket.on(CLIENT_EVENTS.HEARTBEAT, () => {
    if (socket.data.tripId) {
      heartbeat(socket.data.tripId, user.id);
    }
  });

  // -------------------------------------------------------------------------
  // Disconnect
  // -------------------------------------------------------------------------
  socket.on('disconnect', () => {
    const tripId = socket.data.tripId;
    if (!tripId) return;
    userLeft(tripId, user.id, (list) => {
      void emitToAuthorizedTripRoom(io, tripId, SERVER_EVENTS.PRESENCE_UPDATE, list);
    });
  });
};

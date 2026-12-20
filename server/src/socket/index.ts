/**
 * Socket.IO server setup.
 * Attach this to the HTTP server returned by `app.listen()`.
 */
import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { getBackendUrl, isLocalEnv } from '../env';
import { logInfo } from '../logger';
import { socketAuthMiddleware } from './authMiddleware';
import { registerChatHandlers } from './chatHandler';
import { registerBlogHandlers } from './blogHandler';

let io: Server | null = null;

export const createSocketServer = (httpServer: HttpServer): Server => {
  // Default matches app.ts's HTTP CORS default ('https://wander-bunnies.com'), not a
  // localhost fallback — a wrong default would silently reject every WebSocket
  // handshake in production while HTTP API calls continued to work.
  const webUrl = getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com';
  // Mirrors app.ts's HTTP CORS allowlist: any localhost/127.0.0.1 port in local
  // dev, since Expo web can bind to different ports (8081, 4173, 19006, ...).
  const corsOrigins: (string | RegExp)[] = isLocalEnv()
    ? [/^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/, webUrl]
    : [webUrl];

  io = new Server(httpServer, {
    cors: {
      origin: corsOrigins,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    // Accept both transports for every client. WebSocket upgrades can get
    // blocked before reaching Socket.IO on some hosting paths (see the
    // matching comment in app/utils/socket.ts); polling is the fallback that
    // keeps chat reachable when that happens, on web and native alike.
    transports: ['websocket', 'polling'],
  });

  io.use(socketAuthMiddleware);

  io.on('connection', (socket) => {
    // A connected client must not keep issuing reads after its session is revoked.
    socket.use((_packet, next) => socketAuthMiddleware(socket, error => {
      if (error) socket.disconnect(true);
      next(error);
    }));
    logInfo(`[socket] connected: ${socket.id} user=${socket.data.user?.id}`);
    if (socket.data.user?.id) void socket.join(`user:${socket.data.user.id}`);
    registerChatHandlers(io!, socket);
    registerBlogHandlers(io!, socket);
  });

  logInfo('[socket] Socket.IO server initialized');
  return io;
};

/** Returns the active Socket.IO server instance (or null if not yet created). */
export const getIo = (): Server | null => io;

/** Closes a person's live connections, for example when a password change ends their sessions. */
export const disconnectUser = (userId: string): void => {
  io?.in(`user:${userId}`).disconnectSockets(true);
};

import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { TokenService } from '../auth/token.service';
import { AuthPayload } from '../auth/auth.types';
import { createClient, RedisClientType } from 'redis';
import { CHANNEL_EVENTS_REALTIME } from './streams.constants';

/**
 * EventsGateway — WebSocket server for real-time activity feed.
 *
 * Design: Each store_id is its own Socket.io room. Clients join
 * by sending { store_id } after connecting. This gives us free
 * multi-tenant isolation.
 */
@WebSocketGateway({
  cors: { origin: '*' },
  namespace: '/analytics',
})
export class EventsGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(EventsGateway.name);
  private readonly clientStore = new Map<string, string>();

  // Track active connections per store for "live visitors" metric
  private storeConnections = new Map<string, Set<string>>();
  private realtimeSubscriber: RedisClientType | null = null;

  constructor(private readonly tokenService: TokenService) {}

  async onModuleInit() {
    await this.startRealtimeSubscription();
  }

  async onModuleDestroy() {
    if (!this.realtimeSubscriber) return;
    if (this.realtimeSubscriber.isOpen) {
      await this.realtimeSubscriber.quit().catch(() => null);
    }
    this.realtimeSubscriber = null;
  }

  handleConnection(client: Socket) {
    const token = this.extractBearerToken(client);
    if (!token) {
      client.disconnect();
      return;
    }

    let payload: AuthPayload;
    try {
      payload = this.tokenService.verify(token);
    } catch {
      client.disconnect();
      return;
    }

    const storeId = payload.store_id;
    client.data.auth = payload;
    this.clientStore.set(client.id, storeId);
    client.join(`store:${storeId}`);
    this.addConnection(storeId, client.id);
    this.broadcastLiveVisitors(storeId);
    this.logger.log(`Client connected: ${client.id} store=${storeId}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
    const storeId = this.clientStore.get(client.id);
    if (!storeId) return;
    this.clientStore.delete(client.id);
    const sockets = this.storeConnections.get(storeId);
    if (!sockets) return;
    if (sockets.has(client.id)) {
      sockets.delete(client.id);
      if (sockets.size === 0) {
        this.storeConnections.delete(storeId);
      }
      this.broadcastLiveVisitors(storeId);
    }
  }

  @SubscribeMessage('subscribe_store')
  handleSubscribeStore(
    @MessageBody() data: { store_id?: string },
    @ConnectedSocket() client: Socket,
  ) {
    const claimedStore = client.data?.auth?.store_id as string | undefined;
    if (!claimedStore) {
      client.disconnect();
      return { status: 'unauthorized' };
    }

    if (data?.store_id && data.store_id !== claimedStore) {
      return { status: 'forbidden', message: 'Cannot subscribe to another store' };
    }

    client.join(`store:${claimedStore}`);
    this.addConnection(claimedStore, client.id);
    this.broadcastLiveVisitors(claimedStore);

    return { status: 'subscribed', store_id: claimedStore };
  }

  private extractBearerToken(client: Socket): string | null {
    const fromAuth = client.handshake.auth?.token;
    if (typeof fromAuth === 'string' && fromAuth.length > 0) {
      return fromAuth;
    }

    const header = client.handshake.headers.authorization;
    if (!header) return null;
    const raw = Array.isArray(header) ? header[0] : header;
    const [scheme, token] = raw.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
    return token;
  }

  private addConnection(storeId: string, clientId: string) {
    if (!this.storeConnections.has(storeId)) {
      this.storeConnections.set(storeId, new Set());
    }
    this.storeConnections.get(storeId)!.add(clientId);
  }

  broadcastEvent(storeId: string, event: Record<string, any>) {
    this.server.to(`store:${storeId}`).emit('new_event', event);
  }

  broadcastLiveVisitors(storeId: string) {
    const count = this.storeConnections.get(storeId)?.size ?? 0;
    this.server.to(`store:${storeId}`).emit('live_visitors', { count });
  }

  getLiveVisitorCount(storeId: string): number {
    return this.storeConnections.get(storeId)?.size ?? 0;
  }

  private async startRealtimeSubscription() {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      this.logger.warn('REDIS_URL missing; real-time event bridge is disabled');
      return;
    }

    this.realtimeSubscriber = createClient({ url: redisUrl });
    this.realtimeSubscriber.on('error', (error) => {
      this.logger.error(`Realtime subscriber error: ${String(error)}`);
    });
    await this.realtimeSubscriber.connect();

    await this.realtimeSubscriber.subscribe(CHANNEL_EVENTS_REALTIME, (rawMessage) => {
      try {
        const parsed = JSON.parse(rawMessage) as {
          store_id?: string;
          event?: Record<string, unknown>;
        };
        if (!parsed.store_id || !parsed.event) return;
        this.broadcastEvent(parsed.store_id, parsed.event);
      } catch (error) {
        this.logger.warn(`Invalid realtime payload: ${String(error)}`);
      }
    });

    this.logger.log(`Subscribed to realtime channel: ${CHANNEL_EVENTS_REALTIME}`);
  }
}

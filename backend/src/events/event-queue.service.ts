import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createClient, RedisClientType } from 'redis';
import { IngestEventDto } from './events.dto';
import { STREAM_EVENTS_INGEST } from './streams.constants';

@Injectable()
export class EventQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventQueueService.name);
  private client: RedisClientType | null = null;

  async onModuleInit() {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      throw new ServiceUnavailableException('REDIS_URL is required for async ingestion');
    }

    this.client = createClient({ url: redisUrl });
    this.client.on('error', (error) => {
      this.logger.error(`Redis client error: ${String(error)}`);
    });
    await this.client.connect();
  }

  async onModuleDestroy() {
    if (!this.client) return;
    if (this.client.isOpen) {
      await this.client.quit().catch(() => null);
    }
    this.client = null;
  }

  async ping(): Promise<boolean> {
    const client = this.ensureClient();
    try {
      const result = await client.ping();
      return result === 'PONG';
    } catch {
      return false;
    }
  }

  async enqueueEvents(
    events: IngestEventDto[],
    requestId: string,
  ): Promise<{ accepted: number; streamIds: string[] }> {
    const client = this.ensureClient();
    if (!events.length) {
      return { accepted: 0, streamIds: [] };
    }

    const now = Date.now();
    const streamIds = await Promise.all(
      events.map(async (event) =>
        client.xAdd(STREAM_EVENTS_INGEST, '*', {
          payload: JSON.stringify(event),
          request_id: requestId,
          attempt: '0',
          enqueued_at: String(now),
          next_attempt_at: String(now),
        }),
      ),
    );

    return { accepted: streamIds.length, streamIds };
  }

  private ensureClient(): RedisClientType {
    if (!this.client || !this.client.isOpen) {
      throw new ServiceUnavailableException('Redis queue is unavailable');
    }
    return this.client;
  }
}

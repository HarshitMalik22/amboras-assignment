import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DateRange } from '../analytics/analytics-query.dto';
import { IngestEventDto } from './events.dto';
import { EventQueueService } from './event-queue.service';
import { DEFAULT_MAX_BATCH_SIZE } from './streams.constants';

@Injectable()
export class EventsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly eventQueue: EventQueueService,
  ) {}

  async ingest(dto: IngestEventDto): Promise<{ accepted: number; requestId: string }> {
    const requestId = randomUUID();
    const { accepted } = await this.eventQueue.enqueueEvents([dto], requestId);
    return { accepted, requestId };
  }

  async ingestBatch(events: IngestEventDto[]): Promise<{ accepted: number; requestId: string }> {
    const requestId = randomUUID();
    const slice = events.slice(0, DEFAULT_MAX_BATCH_SIZE);
    const { accepted } = await this.eventQueue.enqueueEvents(slice, requestId);
    return { accepted, requestId };
  }

  async getRecentActivity(storeId: string, limit = 20, range?: DateRange) {
    if (!range) {
      return this.ds.query(
        `SELECT event_id, store_id, event_type, product_id, amount, currency, created_at
         FROM events
         WHERE store_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [storeId, limit],
      );
    }

    return this.ds.query(
      `SELECT event_id, store_id, event_type, product_id, amount, currency, created_at
       FROM events
       WHERE store_id = $1
         AND created_at >= $2::date
         AND created_at < ($3::date + INTERVAL '1 day')
       ORDER BY created_at DESC
       LIMIT $4`,
      [storeId, range.from, range.to, limit],
    );
  }
}

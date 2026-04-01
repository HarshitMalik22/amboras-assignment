import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { IngestEventDto } from './events.dto';

interface PreparedEventRow {
  event_id: string;
  store_id: string;
  event_type: IngestEventDto['event_type'];
  product_id: string | null;
  amount: number;
  currency: string;
  created_at: string;
}

export interface StoreWatermark {
  storeId: string;
  version: number;
}

export interface PersistedRealtimeEvent {
  event_id: string;
  store_id: string;
  event_type: IngestEventDto['event_type'];
  product_id: string | null;
  amount: string;
  currency: string;
  created_at: string;
}

export interface PersistBatchResult {
  insertedCount: number;
  watermarks: StoreWatermark[];
  insertedEvents: PersistedRealtimeEvent[];
}

@Injectable()
export class AggregationPersistenceService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async persistBatch(events: IngestEventDto[]): Promise<PersistBatchResult> {
    const prepared = events.map((event) => this.prepareEvent(event));
    if (!prepared.length) {
      return { insertedCount: 0, watermarks: [], insertedEvents: [] };
    }

    let insertedRows: PreparedEventRow[] = [];
    let watermarks: StoreWatermark[] = [];

    await this.ds.transaction(async (em) => {
      insertedRows = await this.insertRawEvents(em, prepared);
      if (!insertedRows.length) return;

      await this.upsertDailyMetrics(em, insertedRows);
      await this.upsertProductMetrics(em, insertedRows);
      await this.upsertMinuteMetrics(em, insertedRows);
      watermarks = await this.bumpStoreWatermarks(em, insertedRows);
    });

    return {
      insertedCount: insertedRows.length,
      watermarks,
      insertedEvents: insertedRows.map((row) => ({
        event_id: row.event_id,
        store_id: row.store_id,
        event_type: row.event_type,
        product_id: row.product_id,
        amount: String(row.amount),
        currency: row.currency,
        created_at: row.created_at,
      })),
    };
  }

  private prepareEvent(dto: IngestEventDto): PreparedEventRow {
    const { event_id, store_id, event_type, timestamp, data = {} } = dto;
    const eventTimestamp = timestamp ? new Date(timestamp) : new Date();
    const safeTimestamp = Number.isNaN(eventTimestamp.getTime()) ? new Date() : eventTimestamp;

    return {
      event_id,
      store_id,
      event_type,
      product_id: data.product_id ?? null,
      amount: Number(data.amount ?? 0),
      currency: data.currency ?? 'USD',
      created_at: safeTimestamp.toISOString(),
    };
  }

  private async insertRawEvents(
    em: EntityManager,
    events: PreparedEventRow[],
  ): Promise<PreparedEventRow[]> {
    if (!events.length) return [];

    const rows = await em.query(
      `INSERT INTO events (event_id, store_id, event_type, product_id, amount, currency, created_at)
       SELECT e.event_id, e.store_id, e.event_type, e.product_id, e.amount, e.currency, e.created_at
       FROM jsonb_to_recordset($1::jsonb) AS e(
         event_id text,
         store_id text,
         event_type text,
         product_id text,
         amount numeric,
         currency text,
         created_at timestamptz
       )
       ON CONFLICT (event_id, created_at) DO NOTHING
       RETURNING event_id, store_id, event_type, product_id, amount, currency, created_at`,
      [JSON.stringify(events)],
    );

    return rows.map((row: Record<string, unknown>) => ({
      event_id: String(row.event_id),
      store_id: String(row.store_id),
      event_type: row.event_type as IngestEventDto['event_type'],
      product_id: row.product_id ? String(row.product_id) : null,
      amount: Number(row.amount ?? 0),
      currency: String(row.currency ?? 'USD'),
      created_at: new Date(String(row.created_at)).toISOString(),
    }));
  }

  private async upsertDailyMetrics(em: EntityManager, insertedRows: PreparedEventRow[]) {
    if (!insertedRows.length) return;

    await em.query(
      `INSERT INTO daily_metrics (
         store_id,
         date,
         page_views,
         add_to_carts,
         remove_from_carts,
         checkouts,
         purchases,
         revenue,
         updated_at
       )
       SELECT
         e.store_id,
         DATE(e.created_at),
         SUM(CASE WHEN e.event_type = 'page_view' THEN 1 ELSE 0 END)::bigint,
         SUM(CASE WHEN e.event_type = 'add_to_cart' THEN 1 ELSE 0 END)::bigint,
         SUM(CASE WHEN e.event_type = 'remove_from_cart' THEN 1 ELSE 0 END)::bigint,
         SUM(CASE WHEN e.event_type = 'checkout_started' THEN 1 ELSE 0 END)::bigint,
         SUM(CASE WHEN e.event_type = 'purchase' THEN 1 ELSE 0 END)::bigint,
         SUM(CASE WHEN e.event_type = 'purchase' THEN e.amount::numeric ELSE 0::numeric END),
         NOW()
       FROM jsonb_to_recordset($1::jsonb) AS e(
         event_id text,
         store_id text,
         event_type text,
         product_id text,
         amount numeric,
         currency text,
         created_at timestamptz
       )
       GROUP BY e.store_id, DATE(e.created_at)
       ON CONFLICT (store_id, date) DO UPDATE SET
         page_views         = daily_metrics.page_views + EXCLUDED.page_views,
         add_to_carts       = daily_metrics.add_to_carts + EXCLUDED.add_to_carts,
         remove_from_carts  = daily_metrics.remove_from_carts + EXCLUDED.remove_from_carts,
         checkouts          = daily_metrics.checkouts + EXCLUDED.checkouts,
         purchases          = daily_metrics.purchases + EXCLUDED.purchases,
         revenue            = daily_metrics.revenue + EXCLUDED.revenue,
         updated_at         = NOW()`,
      [JSON.stringify(insertedRows)],
    );
  }

  private async upsertProductMetrics(em: EntityManager, insertedRows: PreparedEventRow[]) {
    if (!insertedRows.length) return;

    await em.query(
      `INSERT INTO product_daily_metrics (store_id, product_id, date, units_sold, revenue, updated_at)
       SELECT
         e.store_id,
         e.product_id,
         DATE(e.created_at),
         COUNT(*)::bigint,
         SUM(e.amount::numeric),
         NOW()
       FROM jsonb_to_recordset($1::jsonb) AS e(
         event_id text,
         store_id text,
         event_type text,
         product_id text,
         amount numeric,
         currency text,
         created_at timestamptz
       )
       WHERE e.event_type = 'purchase' AND e.product_id IS NOT NULL
       GROUP BY e.store_id, e.product_id, DATE(e.created_at)
       ON CONFLICT (store_id, product_id, date) DO UPDATE SET
         units_sold = product_daily_metrics.units_sold + EXCLUDED.units_sold,
         revenue    = product_daily_metrics.revenue + EXCLUDED.revenue,
         updated_at = NOW()`,
      [JSON.stringify(insertedRows)],
    );
  }

  private async upsertMinuteMetrics(em: EntityManager, insertedRows: PreparedEventRow[]) {
    if (!insertedRows.length) return;

    await em.query(
      `INSERT INTO minute_metrics (
         store_id,
         minute_bucket,
         page_views,
         purchases,
         total_events,
         revenue,
         updated_at
       )
       SELECT
         e.store_id,
         date_trunc('minute', e.created_at),
         SUM(CASE WHEN e.event_type = 'page_view' THEN 1 ELSE 0 END)::bigint,
         SUM(CASE WHEN e.event_type = 'purchase' THEN 1 ELSE 0 END)::bigint,
         COUNT(*)::bigint,
         SUM(CASE WHEN e.event_type = 'purchase' THEN e.amount::numeric ELSE 0::numeric END),
         NOW()
       FROM jsonb_to_recordset($1::jsonb) AS e(
         event_id text,
         store_id text,
         event_type text,
         product_id text,
         amount numeric,
         currency text,
         created_at timestamptz
       )
       GROUP BY e.store_id, date_trunc('minute', e.created_at)
       ON CONFLICT (store_id, minute_bucket) DO UPDATE SET
         page_views   = minute_metrics.page_views + EXCLUDED.page_views,
         purchases    = minute_metrics.purchases + EXCLUDED.purchases,
         total_events = minute_metrics.total_events + EXCLUDED.total_events,
         revenue      = minute_metrics.revenue + EXCLUDED.revenue,
         updated_at   = NOW()`,
      [JSON.stringify(insertedRows)],
    );
  }

  private async bumpStoreWatermarks(
    em: EntityManager,
    insertedRows: PreparedEventRow[],
  ): Promise<StoreWatermark[]> {
    if (!insertedRows.length) return [];

    const rows = await em.query(
      `INSERT INTO store_analytics_watermarks (store_id, version, updated_at)
       SELECT
         e.store_id,
         1::bigint,
         NOW()
       FROM jsonb_to_recordset($1::jsonb) AS e(
         event_id text,
         store_id text,
         event_type text,
         product_id text,
         amount numeric,
         currency text,
         created_at timestamptz
       )
       GROUP BY e.store_id
       ON CONFLICT (store_id) DO UPDATE SET
         version = store_analytics_watermarks.version + 1,
         updated_at = NOW()
       RETURNING store_id, version`,
      [JSON.stringify(insertedRows)],
    );

    return rows.map((row: Record<string, unknown>) => ({
      storeId: String(row.store_id),
      version: Number(row.version ?? 0),
    }));
  }
}

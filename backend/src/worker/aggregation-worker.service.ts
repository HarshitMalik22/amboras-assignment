import {
  createServer,
  IncomingMessage,
  Server as HttpServer,
  ServerResponse,
} from 'http';
import { hostname } from 'os';
import { randomUUID } from 'crypto';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { createClient, RedisClientType } from 'redis';
import {
  CHANNEL_EVENTS_REALTIME,
  STREAM_EVENTS_DLQ,
  STREAM_EVENTS_INGEST,
  STREAM_EVENTS_RETRY,
  STREAM_GROUP_AGG_WORKERS,
  WATERMARK_CACHE_PREFIX,
  WATERMARK_CACHE_TTL_MS,
} from '../events/streams.constants';
import { AggregationPersistenceService } from '../events/aggregation.persistence.service';
import { IngestEventDto } from '../events/events.dto';

interface ParsedStreamMessage {
  id: string;
  rawPayload: string;
  payload: IngestEventDto | null;
  requestId: string;
  attempt: number;
  enqueuedAt: number;
  nextAttemptAt: number;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class AggregationWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AggregationWorkerService.name);

  private readonly streamGroup =
    process.env.REDIS_STREAM_GROUP || STREAM_GROUP_AGG_WORKERS;
  private readonly consumerName =
    process.env.WORKER_CONSUMER_NAME ||
    `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly ingestBatchSize = envInt('WORKER_INGEST_BATCH_SIZE', 1000);
  private readonly ingestBlockMs = envInt('WORKER_INGEST_BLOCK_MS', 100);
  private readonly retryBatchSize = envInt('WORKER_RETRY_BATCH_SIZE', 250);
  private readonly maxAttempts = envInt('WORKER_MAX_ATTEMPTS', 5);
  private readonly retryBaseDelayMs = envInt('WORKER_RETRY_BASE_DELAY_MS', 1000);
  private readonly retryMaxDelayMs = envInt('WORKER_RETRY_MAX_DELAY_MS', 30_000);
  private readonly pendingIdleMs = envInt('WORKER_PENDING_IDLE_MS', 1_000);
  private readonly lagLogIntervalMs = envInt('WORKER_LAG_LOG_INTERVAL_MS', 10_000);
  private readonly lagWarnThreshold = envInt('WORKER_QUEUE_LAG_WARN_THRESHOLD', 10_000);
  private readonly dlqWarnThreshold = envInt('WORKER_DLQ_WARN_THRESHOLD', 100);
  private readonly healthPort = envInt('WORKER_HEALTH_PORT', 4010);

  private redis: RedisClientType | null = null;
  private healthServer: HttpServer | null = null;
  private lagTimer: NodeJS.Timeout | null = null;
  private running = false;
  private groupReady = false;
  private loopTask: Promise<void> | null = null;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly persistence: AggregationPersistenceService,
  ) {}

  async onModuleInit() {
    await this.connectRedis();
    await this.ensureConsumerGroups();
    this.groupReady = true;
    this.running = true;
    this.startHealthServer();
    this.startLagMonitor();
    this.loopTask = this.runLoop();
    this.logger.log(
      `Aggregation worker online group=${this.streamGroup} consumer=${this.consumerName}`,
    );
  }

  async onModuleDestroy() {
    this.running = false;

    if (this.lagTimer) {
      clearInterval(this.lagTimer);
      this.lagTimer = null;
    }

    if (this.healthServer) {
      await new Promise<void>((resolve) => {
        this.healthServer!.close(() => resolve());
      });
      this.healthServer = null;
    }

    if (this.loopTask) {
      await Promise.race([this.loopTask, sleep(2_000)]);
      this.loopTask = null;
    }

    if (this.redis?.isOpen) {
      await this.redis.quit().catch(() => null);
    }
    this.redis = null;
  }

  private async connectRedis() {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      throw new Error('REDIS_URL is required for worker');
    }

    this.redis = createClient({ url: redisUrl });
    this.redis.on('error', (error) => {
      this.logger.error(`Redis worker error: ${String(error)}`);
    });
    await this.redis.connect();
  }

  private async ensureConsumerGroups() {
    const redis = this.ensureRedis();
    await this.ensureGroup(redis, STREAM_EVENTS_INGEST);
    await this.ensureGroup(redis, STREAM_EVENTS_RETRY);
  }

  private async ensureGroup(redis: RedisClientType, stream: string) {
    try {
      await redis.xGroupCreate(stream, this.streamGroup, '$', { MKSTREAM: true });
    } catch (error) {
      const message = String(error);
      if (!message.includes('BUSYGROUP')) {
        throw error;
      }
    }
  }

  private async runLoop() {
    while (this.running) {
      try {
        const reclaimedIngest = await this.claimIdle(STREAM_EVENTS_INGEST, this.ingestBatchSize);
        if (reclaimedIngest.length) {
          await this.processMessages(STREAM_EVENTS_INGEST, reclaimedIngest, false);
          continue;
        }

        const freshIngest = await this.readNew(
          STREAM_EVENTS_INGEST,
          this.ingestBatchSize,
          this.ingestBlockMs,
        );
        if (freshIngest.length) {
          await this.processMessages(STREAM_EVENTS_INGEST, freshIngest, false);
          continue;
        }

        const reclaimedRetry = await this.claimIdle(STREAM_EVENTS_RETRY, this.retryBatchSize);
        if (reclaimedRetry.length) {
          await this.processMessages(STREAM_EVENTS_RETRY, reclaimedRetry, true);
          continue;
        }

        const freshRetry = await this.readNew(STREAM_EVENTS_RETRY, this.retryBatchSize, 20);
        if (freshRetry.length) {
          await this.processMessages(STREAM_EVENTS_RETRY, freshRetry, true);
          continue;
        }
      } catch (error) {
        this.logger.error(`Worker loop error: ${String(error)}`);
        await sleep(250);
      }
    }
  }

  private async processMessages(
    sourceStream: string,
    messages: ParsedStreamMessage[],
    isRetryStream: boolean,
  ) {
    if (!messages.length) return;

    const invalid = messages.filter((message) => !message.payload);
    if (invalid.length) {
      await this.moveToDlq(sourceStream, invalid, 'Invalid payload JSON');
      await this.ack(sourceStream, invalid.map((item) => item.id));
    }

    let candidates = messages.filter((message) => !!message.payload);
    if (isRetryStream && candidates.length) {
      const now = Date.now();
      const due = candidates.filter((message) => message.nextAttemptAt <= now);
      const deferred = candidates.filter((message) => message.nextAttemptAt > now);

      if (deferred.length) {
        const minDelay = Math.min(
          ...deferred.map((message) => Math.max(message.nextAttemptAt - now, 1)),
        );
        await sleep(Math.min(minDelay, this.pendingIdleMs));
      }

      candidates = due;
    }

    if (!candidates.length) return;

    const payloads = candidates.map((message) => message.payload!).filter(Boolean);
    try {
      const startedAt = Date.now();
      const result = await this.persistence.persistBatch(payloads);
      await this.publishWatermarks(result.watermarks);
      await this.publishRealtimeEvents(result.insertedEvents);
      await this.ack(sourceStream, candidates.map((item) => item.id));
      const elapsedMs = Date.now() - startedAt;

      this.logger.log(
        `batch_processed stream=${sourceStream} received=${payloads.length} ` +
          `inserted=${result.insertedCount} latencyMs=${elapsedMs}`,
      );
    } catch (error) {
      await this.handleProcessFailure(sourceStream, candidates, error);
    }
  }

  private async handleProcessFailure(
    sourceStream: string,
    messages: ParsedStreamMessage[],
    error: unknown,
  ) {
    const redis = this.ensureRedis();
    const errorMessage = String(error);
    const now = Date.now();

    await Promise.all(
      messages.map(async (message) => {
        const nextAttempt = message.attempt + 1;
        if (nextAttempt > this.maxAttempts) {
          await redis.xAdd(STREAM_EVENTS_DLQ, '*', {
            payload: message.rawPayload,
            request_id: message.requestId,
            attempt: String(nextAttempt),
            failed_at: String(now),
            source_stream: sourceStream,
            error: errorMessage.slice(0, 500),
          });
          return;
        }

        const delay = Math.min(
          this.retryBaseDelayMs * Math.pow(2, Math.max(nextAttempt - 1, 0)),
          this.retryMaxDelayMs,
        );

        await redis.xAdd(STREAM_EVENTS_RETRY, '*', {
          payload: message.rawPayload,
          request_id: message.requestId,
          attempt: String(nextAttempt),
          enqueued_at: String(message.enqueuedAt || now),
          next_attempt_at: String(now + delay),
        });
      }),
    );

    await this.ack(sourceStream, messages.map((item) => item.id));
    this.logger.warn(
      `batch_failed stream=${sourceStream} count=${messages.length} error=${errorMessage}`,
    );
  }

  private async moveToDlq(
    sourceStream: string,
    messages: ParsedStreamMessage[],
    reason: string,
  ) {
    const redis = this.ensureRedis();
    const now = Date.now();

    await Promise.all(
      messages.map((message) =>
        redis.xAdd(STREAM_EVENTS_DLQ, '*', {
          payload: message.rawPayload,
          request_id: message.requestId,
          attempt: String(message.attempt),
          failed_at: String(now),
          source_stream: sourceStream,
          error: reason,
        }),
      ),
    );
  }

  private async publishWatermarks(watermarks: Array<{ storeId: string; version: number }>) {
    if (!watermarks.length) return;
    const redis = this.ensureRedis();

    await Promise.all(
      watermarks.map(async ({ storeId, version }) => {
        await redis.set(`${WATERMARK_CACHE_PREFIX}${storeId}`, String(version), {
          PX: WATERMARK_CACHE_TTL_MS,
        });
      }),
    );
  }

  private async publishRealtimeEvents(
    events: Array<{
      store_id: string;
      event_id: string;
      event_type: string;
      product_id: string | null;
      amount: string;
      currency: string;
      created_at: string;
    }>,
  ) {
    if (!events.length) return;
    const redis = this.ensureRedis();

    await Promise.all(
      events.map((event) =>
        redis.publish(
          CHANNEL_EVENTS_REALTIME,
          JSON.stringify({
            store_id: event.store_id,
            event,
          }),
        ),
      ),
    );
  }

  private async ack(stream: string, ids: string[]) {
    if (!ids.length) return;
    const redis = this.ensureRedis();
    await redis.xAck(stream, this.streamGroup, ids);
  }

  private async readNew(stream: string, count: number, blockMs: number) {
    const redis = this.ensureRedis();
    const result = await redis.xReadGroup(
      this.streamGroup,
      this.consumerName,
      { key: stream, id: '>' },
      { COUNT: count, BLOCK: blockMs },
    );

    if (!result || !result.length) return [];
    return this.parseEntries(result[0]?.messages ?? []);
  }

  private async claimIdle(stream: string, count: number) {
    const redis = this.ensureRedis();
    const claimed = await redis.xAutoClaim(
      stream,
      this.streamGroup,
      this.consumerName,
      this.pendingIdleMs,
      '0-0',
      { COUNT: count },
    );
    return this.parseEntries(claimed.messages || []);
  }

  private parseEntries(entries: Array<{ id: string; message: Record<string, unknown> | null }>) {
    return entries
      .filter((entry) => !!entry && !!entry.id && !!entry.message)
      .map((entry) => this.parseMessage(entry.id, entry.message as Record<string, unknown>));
  }

  private parseMessage(id: string, fields: Record<string, unknown>): ParsedStreamMessage {
    const rawPayload = String(fields.payload ?? '{}');
    let payload: IngestEventDto | null = null;
    try {
      payload = JSON.parse(rawPayload) as IngestEventDto;
    } catch {
      payload = null;
    }

    const now = Date.now();
    return {
      id,
      rawPayload,
      payload,
      requestId: String(fields.request_id ?? ''),
      attempt: Number(String(fields.attempt ?? '0')),
      enqueuedAt: Number(String(fields.enqueued_at ?? now)),
      nextAttemptAt: Number(String(fields.next_attempt_at ?? now)),
    };
  }

  private startLagMonitor() {
    this.lagTimer = setInterval(() => {
      void this.logLagMetrics();
    }, this.lagLogIntervalMs);
  }

  private async logLagMetrics() {
    try {
      const redis = this.ensureRedis();
      const [ingestLag, retryLag, dlqLag] = await Promise.all([
        redis.xLen(STREAM_EVENTS_INGEST),
        redis.xLen(STREAM_EVENTS_RETRY),
        redis.xLen(STREAM_EVENTS_DLQ),
      ]);

      const totalLag = ingestLag + retryLag;
      this.logger.log(`queue_lag ingest=${ingestLag} retry=${retryLag} dlq=${dlqLag}`);

      if (totalLag > this.lagWarnThreshold) {
        this.logger.warn(`queue_lag_high total=${totalLag} threshold=${this.lagWarnThreshold}`);
      }
      if (dlqLag > this.dlqWarnThreshold) {
        this.logger.warn(`dlq_depth_high depth=${dlqLag} threshold=${this.dlqWarnThreshold}`);
      }
    } catch (error) {
      this.logger.error(`Failed to log lag metrics: ${String(error)}`);
    }
  }

  private startHealthServer() {
    this.healthServer = createServer((req, res) => {
      void this.handleHealthRequest(req.url || '', res);
    });
    this.healthServer.listen(this.healthPort, () => {
      this.logger.log(`Worker health endpoint listening on :${this.healthPort}`);
    });
  }

  private async handleHealthRequest(path: string, res: ServerResponse<IncomingMessage>) {
    if (path !== '/health/ready') {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }

    const dbReady = await this.checkDb();
    const redisReady = await this.checkRedis();
    const ready = dbReady && redisReady && this.groupReady;

    res.statusCode = ready ? 200 : 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        status: ready ? 'ok' : 'degraded',
        dbReady,
        redisReady,
        groupReady: this.groupReady,
      }),
    );
  }

  private async checkDb(): Promise<boolean> {
    try {
      await this.ds.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  private async checkRedis(): Promise<boolean> {
    try {
      const redis = this.ensureRedis();
      return (await redis.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  private ensureRedis(): RedisClientType {
    if (!this.redis || !this.redis.isOpen) {
      throw new Error('Redis connection not available');
    }
    return this.redis;
  }
}

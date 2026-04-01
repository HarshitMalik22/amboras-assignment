import { Module, Logger, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CacheModule } from '@nestjs/cache-manager';
import { ConfigModule } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { EventsModule } from './events/events.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AuthModule } from './auth/auth.module';
import { HealthModule } from './health/health.module';

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),

    TypeOrmModule.forRoot({
      type: 'postgres',
      url:
        process.env.DATABASE_URL ||
        'postgresql://postgres:postgres@localhost:5432/amboras_analytics',
      autoLoadEntities: true,
      synchronize: false, // Schema managed by schema.sql
      extra: {
        max: envInt('DB_POOL_MAX', 40),
        connectionTimeoutMillis: envInt('DB_CONNECT_TIMEOUT_MS', 3_000),
        statement_timeout: envInt('DB_STATEMENT_TIMEOUT_MS', 1_500),
        query_timeout: envInt('DB_QUERY_TIMEOUT_MS', 1_500),
        idle_in_transaction_session_timeout: envInt('DB_IDLE_IN_TX_TIMEOUT_MS', 5_000),
      },
    }),

    // Redis cache with in-memory fallback
    CacheModule.register({
      isGlobal: true,
      ...(process.env.REDIS_URL
        ? {
            store: require('cache-manager-redis-yet').redisStore,
            url: process.env.REDIS_URL,
          }
        : {}),
      ttl: 30_000,
    }),

    EventsModule,
    AnalyticsModule,
    AuthModule,
    HealthModule,
  ],
})
export class AppModule {
  private readonly logger = new Logger(AppModule.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    const compatibilityPatches = [
      `ALTER TABLE IF EXISTS daily_metrics
       ADD COLUMN IF NOT EXISTS remove_from_carts BIGINT NOT NULL DEFAULT 0`,
      `CREATE TABLE IF NOT EXISTS minute_metrics (
         store_id        VARCHAR(64)   NOT NULL,
         minute_bucket   TIMESTAMPTZ   NOT NULL,
         page_views      BIGINT        NOT NULL DEFAULT 0,
         purchases       BIGINT        NOT NULL DEFAULT 0,
         total_events    BIGINT        NOT NULL DEFAULT 0,
         revenue         NUMERIC(14,2) NOT NULL DEFAULT 0,
         updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
         PRIMARY KEY (store_id, minute_bucket)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_minute_metrics_store_bucket
       ON minute_metrics (store_id, minute_bucket DESC)`,
      `CREATE TABLE IF NOT EXISTS store_analytics_watermarks (
         store_id    VARCHAR(64) PRIMARY KEY,
         version     BIGINT      NOT NULL DEFAULT 0,
         updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`,
      `CREATE INDEX IF NOT EXISTS idx_product_metrics_store_date_revenue
       ON product_daily_metrics (store_id, date DESC, revenue DESC)`,
    ];

    await Promise.all(
      compatibilityPatches.map((sql) =>
        this.dataSource.query(sql).catch((error) => {
          this.logger.warn(`Schema compatibility patch failed: ${String(error)}`);
        }),
      ),
    );

    this.logger.log('AppModule initialized');
  }
}

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AggregationPersistenceService } from '../events/aggregation.persistence.service';
import { AggregationWorkerService } from './aggregation-worker.service';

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
      synchronize: false,
      extra: {
        max: envInt('DB_POOL_MAX', 40),
        connectionTimeoutMillis: envInt('DB_CONNECT_TIMEOUT_MS', 3_000),
        statement_timeout: envInt('DB_STATEMENT_TIMEOUT_MS', 1_500),
        query_timeout: envInt('DB_QUERY_TIMEOUT_MS', 1_500),
        idle_in_transaction_session_timeout: envInt('DB_IDLE_IN_TX_TIMEOUT_MS', 5_000),
      },
    }),
  ],
  providers: [AggregationPersistenceService, AggregationWorkerService],
})
export class WorkerModule {}

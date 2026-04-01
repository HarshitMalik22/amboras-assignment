import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EventQueueService } from '../events/event-queue.service';

@Controller('api/v1/health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly eventQueue: EventQueueService,
  ) {}

  @Get('ready')
  async ready() {
    const dbReady = await this.checkDb();
    const redisReady = await this.eventQueue.ping();

    if (!dbReady || !redisReady) {
      throw new ServiceUnavailableException({
        status: 'degraded',
        dbReady,
        redisReady,
      });
    }

    return {
      status: 'ok',
      dbReady,
      redisReady,
    };
  }

  private async checkDb(): Promise<boolean> {
    try {
      await this.ds.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}

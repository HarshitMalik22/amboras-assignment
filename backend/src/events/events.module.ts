import { Module } from '@nestjs/common';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';
import { EventsGateway } from './events.gateway';
import { AuthModule } from '../auth/auth.module';
import { EventQueueService } from './event-queue.service';
import { AggregationPersistenceService } from './aggregation.persistence.service';

@Module({
  imports: [AuthModule],
  controllers: [EventsController],
  providers: [EventsService, EventsGateway, EventQueueService, AggregationPersistenceService],
  exports: [EventsService, EventsGateway, EventQueueService, AggregationPersistenceService],
})
export class EventsModule {}

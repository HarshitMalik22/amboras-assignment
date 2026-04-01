import { Controller, Post, Body, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { EventsService } from './events.service';
import { IngestEventDto, IngestBatchDto } from './events.dto';
import { spawn } from 'child_process';
import { IngestGuard } from '../auth/ingest.guard';

@Controller('api/v1/events')
@UseGuards(IngestGuard)
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async ingest(@Body() dto: IngestEventDto) {
    return this.eventsService.ingest(dto);
  }

  @Post('batch')
  @HttpCode(HttpStatus.ACCEPTED)
  async ingestBatch(@Body() dto: IngestBatchDto) {
    return this.eventsService.ingestBatch(dto.events);
  }

  @Post('simulate')
  async simulate(
    @Body()
    dto: { storeId?: string; duration?: number; rate?: number; seedDays?: number },
  ) {
    const storeId = dto.storeId || 'store_alpha';
    const duration = Math.max(5, Math.min(dto.duration || 60, 300));
    const rate = Math.max(10, Math.min(dto.rate || 150, 1000));
    const seedDays = Math.max(0, Math.min(dto.seedDays || 0, 30));
    const safeStore = storeId.replace(/[^a-zA-Z0-9_-]/g, '');

    const args = [
      'scripts/simulate-events.js',
      '--store',
      safeStore,
      '--rate',
      String(rate),
      '--duration',
      String(duration),
    ];
    if (seedDays > 0) {
      args.push('--seed-days', String(seedDays));
    }

    // Detached child avoids tying simulation lifecycle to request socket.
    const child = spawn('node', args, {
      cwd: process.cwd(),
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    return {
      success: true,
      message: `Simulation started for ${duration}s at ${rate} events/s (seedDays=${seedDays})`,
      seedDays,
      duration,
      rate,
    };
  }
}

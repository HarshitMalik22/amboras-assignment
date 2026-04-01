import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

export class AnalyticsRangeQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class TopProductsQueryDto extends AnalyticsRangeQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class RecentActivityQueryDto extends AnalyticsRangeQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class DateRange {
  from: string;
  to: string;
}

export function normalizeDateRange(
  query: AnalyticsRangeQueryDto,
  fallbackDays = 30,
  maxWindowDays = 90,
): DateRange {
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const to = query.to ? toUtcDate(query.to) : today;
  const defaultFrom = new Date(to);
  defaultFrom.setUTCDate(defaultFrom.getUTCDate() - (fallbackDays - 1));
  const from = query.from ? toUtcDate(query.from) : defaultFrom;

  if (from > to) {
    throw new Error('from must be earlier than or equal to to');
  }

  const daysDiff = Math.floor((to.getTime() - from.getTime()) / 86_400_000) + 1;
  if (daysDiff > maxWindowDays) {
    throw new Error(`date range cannot exceed ${maxWindowDays} days`);
  }

  return { from: toIsoDate(from), to: toIsoDate(to) };
}

function toUtcDate(dateStr: string): Date {
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('invalid date');
  }
  return parsed;
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

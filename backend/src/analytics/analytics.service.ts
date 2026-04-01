import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Cache } from 'cache-manager';
import { performance } from 'node:perf_hooks';
import { DataSource } from 'typeorm';
import { EventsGateway } from '../events/events.gateway';
import { EventsService } from '../events/events.service';
import { WATERMARK_CACHE_PREFIX } from '../events/streams.constants';
import { AnalyticsRangeQueryDto, DateRange } from './analytics-query.dto';

// cache-manager v5 uses milliseconds for TTL
const CACHE_TTL_OVERVIEW = 30_000; // 30 seconds
const CACHE_TTL_TOP_PRODUCTS = 60_000; // 60 seconds
const CACHE_TTL_WATERMARK = 1_000; // 1 second
const SLOW_QUERY_THRESHOLD_MS = 200;

interface DailyMetricRow {
  date: string | Date;
  page_views: string | number;
  add_to_carts: string | number;
  remove_from_carts: string | number;
  checkouts: string | number;
  purchases: string | number;
  revenue: string | number;
}

interface PeriodMetrics {
  pageViews: number;
  addToCarts: number;
  removeFromCarts: number;
  checkouts: number;
  purchases: number;
  revenue: number;
}

interface LiveMetrics {
  dashboardSessions: number;
  storeActivity5m: number;
}

/**
 * AnalyticsService — serves all dashboard queries.
 *
 * Read path: Pre-aggregated tables (daily_metrics, product_daily_metrics, minute_metrics)
 * + store-level watermark versions → Redis cache (30–60s TTL) → response.
 */
@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly overviewInFlight = new Map<string, Promise<any>>();
  private readonly topProductsInFlight = new Map<string, Promise<any>>();

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly eventsService: EventsService,
    private readonly eventsGateway: EventsGateway,
  ) {}

  async getOverview(storeId: string, range: DateRange, rawQuery?: AnalyticsRangeQueryDto) {
    const rollingRange = this.lastNDaysRange(30);
    const todayIso = this.utcTodayIso();
    const weekRange: DateRange = { from: this.shiftIsoDate(todayIso, -6), to: todayIso };
    const monthRange: DateRange = { from: this.shiftIsoDate(todayIso, -29), to: todayIso };
    const watermark = await this.getStoreWatermark(storeId);
    const cacheKey = `overview:${storeId}:${range.from}:${range.to}:wm:${watermark}`;

    const cached = await this.cache.get(cacheKey).catch(() => null);
    if (cached) return cached;

    return this.withSingleFlight(this.overviewInFlight, cacheKey, async () => {
      const selectedRows = await this.fetchDailyMetrics(storeId, range);
      const rollingRows =
        range.from === rollingRange.from && range.to === rollingRange.to
          ? selectedRows
          : await this.fetchDailyMetrics(storeId, rollingRange);

      const today = this.sumRowsInDateRange(rollingRows, todayIso, todayIso);
      const week = this.sumRowsInDateRange(rollingRows, weekRange.from, weekRange.to);
      const month = this.sumRowsInDateRange(rollingRows, monthRange.from, monthRange.to);
      const selectedRangeTotals = this.sumRowsInDateRange(selectedRows, range.from, range.to);
      const live = await this.getLiveMetrics(storeId);

      const conversionRate =
        month.pageViews > 0 ? ((month.purchases / month.pageViews) * 100).toFixed(2) : '0.00';
      const selectedWindowConversionRate =
        selectedRangeTotals.pageViews > 0
          ? ((selectedRangeTotals.purchases / selectedRangeTotals.pageViews) * 100).toFixed(2)
          : '0.00';

      const eventsByType = {
        page_view: selectedRangeTotals.pageViews,
        add_to_cart: selectedRangeTotals.addToCarts,
        remove_from_cart: selectedRangeTotals.removeFromCarts,
        checkout_started: selectedRangeTotals.checkouts,
        purchase: selectedRangeTotals.purchases,
      };

      const result = {
        today,
        week,
        month,
        conversionRate: parseFloat(conversionRate),
        liveVisitors: live.dashboardSessions,
        totalEvents:
          selectedRangeTotals.pageViews +
          selectedRangeTotals.addToCarts +
          selectedRangeTotals.removeFromCarts +
          selectedRangeTotals.checkouts +
          selectedRangeTotals.purchases,
        eventsByType,
        dailySeries: this.buildDailySeries(selectedRows, range.from, range.to),
        rangeVersion: String(watermark),
        selectedWindow: {
          from: range.from,
          to: range.to,
          metrics: selectedRangeTotals,
          conversionRate: parseFloat(selectedWindowConversionRate),
        },
        live,
        detailMetrics: this.buildDetailMetrics(selectedRangeTotals),
        ...(rawQuery?.from || rawQuery?.to
          ? {
              selectedRange: {
                from: range.from,
                to: range.to,
              },
            }
          : {}),
      };

      await this.cache.set(cacheKey, result, CACHE_TTL_OVERVIEW).catch(() => null);
      return result;
    });
  }

  async getTopProducts(storeId: string, range: DateRange, limit = 10) {
    const watermark = await this.getStoreWatermark(storeId);
    const cacheKey = `top_products:${storeId}:${range.from}:${range.to}:${limit}:v${watermark}`;

    const cached = await this.cache.get(cacheKey).catch(() => null);
    if (cached) return cached;

    return this.withSingleFlight(this.topProductsInFlight, cacheKey, async () => {
      const rows = await this.timedQuery(
        'top-products',
        `SELECT
           product_id,
           SUM(units_sold)::bigint AS units_sold,
           SUM(revenue)::numeric   AS revenue
         FROM product_daily_metrics
         WHERE store_id = $1
           AND date BETWEEN $2::date AND $3::date
         GROUP BY product_id
         ORDER BY revenue DESC
         LIMIT $4`,
        [storeId, range.from, range.to, limit],
      );

      await this.cache.set(cacheKey, rows, CACHE_TTL_TOP_PRODUCTS).catch(() => null);
      return rows;
    });
  }

  async getRecentActivity(storeId: string, limit = 20, range?: DateRange) {
    return this.eventsService.getRecentActivity(storeId, limit, range);
  }

  private sumRowsInDateRange(rows: DailyMetricRow[], from: string, to: string): PeriodMetrics {
    return rows.reduce((acc, row) => {
      const rowDate = this.toIsoDate(row.date);
      if (rowDate < from || rowDate > to) {
        return acc;
      }

      return {
        pageViews: acc.pageViews + Number(row.page_views),
        addToCarts: acc.addToCarts + Number(row.add_to_carts),
        removeFromCarts: acc.removeFromCarts + Number(row.remove_from_carts),
        checkouts: acc.checkouts + Number(row.checkouts),
        purchases: acc.purchases + Number(row.purchases),
        revenue: acc.revenue + Number(row.revenue),
      };
    }, this.emptyMetrics());
  }

  private emptyMetrics(): PeriodMetrics {
    return {
      pageViews: 0,
      addToCarts: 0,
      removeFromCarts: 0,
      checkouts: 0,
      purchases: 0,
      revenue: 0,
    };
  }

  private buildDailySeries(rows: DailyMetricRow[], from: string, to: string) {
    const dateMap = new Map<string, any>();
    const current = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);

    while (current <= end) {
      const dString = current.toISOString().slice(0, 10);
      dateMap.set(dString, {
        date: dString,
        revenue: 0,
        pageViews: 0,
        purchases: 0,
      });
      current.setUTCDate(current.getUTCDate() + 1);
    }

    for (const row of rows) {
      const dString = this.toIsoDate(row.date);
      if (dateMap.has(dString)) {
        dateMap.set(dString, {
          date: dString,
          revenue: Number(row.revenue),
          pageViews: Number(row.page_views),
          purchases: Number(row.purchases),
        });
      }
    }

    return Array.from(dateMap.values());
  }

  private async fetchDailyMetrics(storeId: string, range: DateRange): Promise<DailyMetricRow[]> {
    return (await this.timedQuery(
      'daily-metrics',
      `SELECT
         date,
         page_views,
         add_to_carts,
         remove_from_carts,
         checkouts,
         purchases,
         revenue
       FROM daily_metrics
       WHERE store_id = $1
         AND date BETWEEN $2::date AND $3::date
       ORDER BY date DESC`,
      [storeId, range.from, range.to],
    )) as DailyMetricRow[];
  }

  private buildDetailMetrics(metrics: PeriodMetrics) {
    const addToCartRate = this.safeRate(metrics.addToCarts, metrics.pageViews);
    const checkoutStartRate = this.safeRate(metrics.checkouts, metrics.addToCarts);
    const purchaseRate = this.safeRate(metrics.purchases, metrics.checkouts);
    const cartAbandonmentRate = this.safeRate(
      Math.max(metrics.addToCarts - metrics.purchases, 0),
      metrics.addToCarts,
    );
    const aov = metrics.purchases > 0 ? metrics.revenue / metrics.purchases : 0;
    const revenuePerVisitor = metrics.pageViews > 0 ? metrics.revenue / metrics.pageViews : 0;

    return {
      addToCartRate,
      checkoutStartRate,
      purchaseRate,
      cartAbandonmentRate,
      aov,
      revenuePerVisitor,
    };
  }

  private safeRate(numerator: number, denominator: number): number {
    if (denominator <= 0) return 0;
    return Number(((numerator / denominator) * 100).toFixed(2));
  }

  private async getLiveMetrics(storeId: string): Promise<LiveMetrics> {
    const dashboardSessions = this.eventsGateway.getLiveVisitorCount(storeId);
    const rows = await this.timedQuery(
      'live-metrics',
      `SELECT COALESCE(SUM(page_views), 0)::bigint AS count
       FROM minute_metrics
       WHERE store_id = $1
         AND minute_bucket >= date_trunc('minute', NOW()) - INTERVAL '4 minutes'`,
      [storeId],
    );

    return {
      dashboardSessions,
      storeActivity5m: Number(rows[0]?.count ?? 0),
    };
  }

  private async getStoreWatermark(storeId: string): Promise<number> {
    const cacheKey = this.watermarkCacheKey(storeId);
    const cached = await this.cache.get<number | string>(cacheKey).catch(() => null);
    if (cached !== null && cached !== undefined) {
      return Number(cached);
    }

    const rows = await this.timedQuery(
      'store-watermark',
      `SELECT version
       FROM store_analytics_watermarks
       WHERE store_id = $1
       LIMIT 1`,
      [storeId],
    );
    const version = Number(rows[0]?.version ?? 0);

    await this.cache.set(cacheKey, version, CACHE_TTL_WATERMARK).catch(() => null);
    return version;
  }

  private watermarkCacheKey(storeId: string): string {
    return `${WATERMARK_CACHE_PREFIX}${storeId}`;
  }

  private async withSingleFlight<T>(
    pool: Map<string, Promise<T>>,
    key: string,
    runner: () => Promise<T>,
  ): Promise<T> {
    const inflight = pool.get(key);
    if (inflight) {
      return inflight;
    }

    const task = runner().finally(() => pool.delete(key));
    pool.set(key, task);
    return task;
  }

  private async timedQuery<T = Record<string, unknown>>(
    label: string,
    sql: string,
    params: unknown[],
  ): Promise<T[]> {
    const start = performance.now();
    const rows = (await this.ds.query(sql, params)) as T[];
    const elapsedMs = performance.now() - start;
    if (elapsedMs >= SLOW_QUERY_THRESHOLD_MS) {
      this.logger.warn(`${label} query slow: ${elapsedMs.toFixed(1)}ms`);
    }
    return rows;
  }

  private toIsoDate(value: string | Date): string {
    if (value instanceof Date) {
      return value.toISOString().slice(0, 10);
    }
    return value.slice(0, 10);
  }

  private utcTodayIso(): string {
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return today.toISOString().slice(0, 10);
  }

  private shiftIsoDate(dateIso: string, deltaDays: number): string {
    const date = new Date(`${dateIso}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + deltaDays);
    return date.toISOString().slice(0, 10);
  }

  private lastNDaysRange(days: number): DateRange {
    const now = new Date();
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - (days - 1));
    return {
      from: start.toISOString().slice(0, 10),
      to: end.toISOString().slice(0, 10),
    };
  }
}

import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { AuthGuard, RequestWithAuth } from '../auth/auth.guard';
import {
  AnalyticsRangeQueryDto,
  RecentActivityQueryDto,
  TopProductsQueryDto,
  normalizeDateRange,
} from './analytics-query.dto';

@Controller('api/v1/analytics')
@UseGuards(AuthGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('overview')
  async getOverview(@Req() req: RequestWithAuth, @Query() query: AnalyticsRangeQueryDto) {
    const storeId = req.user!.store_id;
    const range = this.safeNormalize(query);
    return this.analyticsService.getOverview(storeId, range, query);
  }

  @Get('top-products')
  async getTopProducts(
    @Req() req: RequestWithAuth,
    @Query() query: TopProductsQueryDto,
  ) {
    const storeId = req.user!.store_id;
    const range = this.safeNormalize(query);
    return this.analyticsService.getTopProducts(storeId, range, query.limit ?? 10);
  }

  @Get('recent-activity')
  async getRecentActivity(
    @Req() req: RequestWithAuth,
    @Query() query: RecentActivityQueryDto,
  ) {
    const storeId = req.user!.store_id;
    const range = this.safeNormalize(query);
    return this.analyticsService.getRecentActivity(storeId, query.limit ?? 20, range);
  }

  private safeNormalize(query: AnalyticsRangeQueryDto) {
    try {
      return normalizeDateRange(query);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }
}

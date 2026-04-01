// lib/api.ts — typed API client
//
// URL strategy:
//   Browser:     relative path (/api/...) → Next.js rewrite proxy → backend
//   SSR/Node:    absolute NEXT_PUBLIC_API_URL → backend directly
const isBrowser = typeof window !== 'undefined';
const API_BASE = isBrowser
  ? ''   // relative — Next.js rewrite handles it
  : (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000');

export class ApiError extends Error {
  status: number;
  body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export type EventType =
  | 'page_view'
  | 'add_to_cart'
  | 'remove_from_cart'
  | 'checkout_started'
  | 'purchase';

export interface PeriodMetrics {
  pageViews: number;
  addToCarts: number;
  removeFromCarts: number;
  checkouts: number;
  purchases: number;
  revenue: number;
}

export interface EventsByType {
  page_view: number;
  add_to_cart: number;
  remove_from_cart: number;
  checkout_started: number;
  purchase: number;
}

export interface DailySeriesPoint {
  date: string;
  revenue: number;
  pageViews: number;
  purchases: number;
}

export interface OverviewData {
  today: PeriodMetrics;
  week: PeriodMetrics;
  month: PeriodMetrics;
  conversionRate: number;
  liveVisitors: number;
  totalEvents: number;
  eventsByType: EventsByType;
  dailySeries: DailySeriesPoint[];
  rangeVersion: string;
  selectedWindow?: {
    from: string;
    to: string;
    metrics: PeriodMetrics;
    conversionRate: number;
  };
  live?: {
    dashboardSessions: number;
    storeActivity5m: number;
  };
  detailMetrics?: {
    addToCartRate: number;
    checkoutStartRate: number;
    purchaseRate: number;
    cartAbandonmentRate: number;
    aov: number;
    revenuePerVisitor: number;
  };
  selectedRange?: {
    from: string;
    to: string;
  };
}

export interface TopProduct {
  product_id: string;
  units_sold: number;
  revenue: string;
}

export interface RecentEvent {
  event_id: string;
  store_id: string;
  event_type: EventType;
  product_id: string | null;
  amount: string;
  currency: string;
  created_at: string;
}

export interface DateRangeParams {
  from?: string;
  to?: string;
}

export interface StoreSummary {
  store_id: string;
  store_name: string;
  owner_email: string;
}

export interface DemoLoginResponse {
  token: string;
  tokenType: 'Bearer';
  store: {
    id: string;
    name: string;
    ownerEmail: string;
  };
  expiresIn: number;
}

function authHeaders(): HeadersInit {
  if (!isBrowser) return { 'Content-Type': 'application/json' };
  const token = localStorage.getItem('amboras_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      ...authHeaders(),
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = text || undefined;
    }
    const message =
      typeof parsed === 'object' && parsed !== null && 'message' in parsed
        ? String((parsed as { message?: unknown }).message ?? `API ${res.status}`)
        : (text || `API ${res.status}`);
    throw new ApiError(res.status, `API ${res.status}: ${message}`, parsed);
  }
  return res.json();
}

export function isApiError(error: unknown): error is ApiError {
  if (!(error && typeof error === 'object')) return false;
  const maybe = error as { status?: unknown; message?: unknown };
  return typeof maybe.status === 'number' || typeof maybe.message === 'string';
}

export function isUnauthorizedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const maybe = error as { status?: unknown; message?: unknown };
  return (
    maybe.status === 401 ||
    (typeof maybe.message === 'string' &&
      (maybe.message.includes('API 401') || maybe.message.includes('Unauthorized')))
  );
}

function withRange(path: string, range?: DateRangeParams): string {
  const qs = new URLSearchParams();
  if (range?.from) qs.set('from', range.from);
  if (range?.to) qs.set('to', range.to);
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

export const fetchers = {
  listStores: () =>
    apiFetch<StoreSummary[]>(`/api/v1/auth/stores`),

  demoLogin: (storeId: string) =>
    apiFetch<DemoLoginResponse>(`/api/v1/auth/demo-login`, {
      method: 'POST',
      body: JSON.stringify({ store_id: storeId }),
    }),

  overview: (range?: DateRangeParams) =>
    apiFetch<OverviewData>(withRange(`/api/v1/analytics/overview`, range)),

  topProducts: (range?: DateRangeParams) =>
    apiFetch<TopProduct[]>(withRange(`/api/v1/analytics/top-products`, range)),

  recentActivity: (range?: DateRangeParams, limit = 20) => {
    const path = withRange(`/api/v1/analytics/recent-activity`, range);
    const sep = path.includes('?') ? '&' : '?';
    return apiFetch<RecentEvent[]>(`${path}${sep}limit=${limit}`);
  },

  simulate: (storeId: string, duration: number, rate: number, seedDays = 0) =>
    apiFetch<{ success: boolean; message: string; accepted?: number; inserted?: number; seedDays?: number }>(`/api/v1/events/simulate`, {
      method: 'POST',
      body: JSON.stringify({ storeId, duration, rate, seedDays }),
      headers: {
        'x-ingest-key': isBrowser ? localStorage.getItem('amboras_ingest_key') || '' : '',
      },
    }),
};

export const swrKeys = {
  stores: () => `stores`,
  overview: (range?: DateRangeParams) => `overview:${range?.from || 'none'}:${range?.to || 'none'}`,
  topProducts: (range?: DateRangeParams) => `top-products:${range?.from || 'none'}:${range?.to || 'none'}`,
  recentActivity: (range?: DateRangeParams) => `recent-activity:${range?.from || 'none'}:${range?.to || 'none'}`,
};

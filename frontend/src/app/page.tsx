'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  fetchers,
  isUnauthorizedError,
  swrKeys,
  type DateRangeParams,
  type OverviewData,
  type RecentEvent,
  type StoreSummary,
  type TopProduct,
} from '@/lib/api';
import { clearSession, readSession, writeSession, type Session } from '@/lib/auth';
import { useRealtimeEvents } from '@/hooks/useRealtimeEvents';
import { formatCurrency, formatNumber, productName, timeAgo } from '@/lib/helpers';

type Preset = 'today' | '7d' | '30d' | 'custom';

function toIsoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function buildRange(preset: Preset, customFrom: string, customTo: string): DateRangeParams {
  const now = new Date();
  const today = toIsoDate(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
  );

  if (preset === 'today') return { from: today, to: today };

  if (preset === 'custom') {
    const fallbackFrom = customFrom || today;
    const fallbackTo = customTo || fallbackFrom;
    const from = fallbackFrom <= fallbackTo ? fallbackFrom : fallbackTo;
    const to = fallbackFrom <= fallbackTo ? fallbackTo : fallbackFrom;
    return { from, to };
  }

  const days = preset === '7d' ? 7 : 30;
  const fromDate = new Date(`${today}T00:00:00.000Z`);
  fromDate.setUTCDate(fromDate.getUTCDate() - (days - 1));
  return { from: toIsoDate(fromDate), to: today };
}

function errorMessage(error?: unknown) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message ?? 'Unknown error');
  }
  return 'Unexpected error';
}

function formatPercent(value: number | undefined): string {
  return `${Number(value || 0).toFixed(2)}%`;
}

function SkeletonBlock({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-white/10 ${className}`} />;
}

function ErrorCard({
  title,
  error,
  onRetry,
}: {
  title: string;
  error?: unknown;
  onRetry: () => void;
}) {
  if (!error) return null;
  return (
    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
      <p className="font-semibold">{title}</p>
      <p className="mt-1 break-all text-rose-100/90">{errorMessage(error)}</p>
      <button
        onClick={onRetry}
        className="mt-2 rounded-md border border-rose-300/40 px-2 py-1 text-[11px] hover:bg-rose-500/20"
      >
        Retry
      </button>
    </div>
  );
}

function KpiCard({
  label,
  value,
  helper,
  accent = 'text-white',
  loading,
}: {
  label: string;
  value: string;
  helper?: string;
  accent?: string;
  loading?: boolean;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-4">
      <p className="text-xs uppercase tracking-wide text-gray-400">{label}</p>
      {loading ? (
        <SkeletonBlock className="mt-2 h-8 w-36" />
      ) : (
        <p className={`mt-2 text-2xl font-bold ${accent}`}>{value}</p>
      )}
      {helper ? <p className="mt-2 text-xs text-gray-400">{helper}</p> : null}
    </div>
  );
}

function LoginScreen({
  stores,
  loading,
  error,
  onLogin,
}: {
  stores?: StoreSummary[];
  loading: boolean;
  error?: unknown;
  onLogin: (storeId: string) => Promise<void>;
}) {
  const [storeId, setStoreId] = useState('store_alpha');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (stores?.length && !stores.find((s) => s.store_id === storeId)) {
      setStoreId(stores[0].store_id);
    }
  }, [stores, storeId]);

  return (
    <main className="min-h-screen bg-[#06070d] px-4 py-10">
      <div className="mx-auto flex min-h-[70vh] w-full max-w-md items-center">
        <div className="w-full rounded-2xl border border-white/10 bg-black/40 p-6 shadow-2xl">
          <h1 className="text-2xl font-bold text-white">Amboras Analytics</h1>
          <p className="mt-2 text-sm text-gray-400">Demo sign-in by store tenant</p>

          <label className="mt-5 block text-xs text-gray-300">Store</label>
          <select
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
            disabled={loading || submitting}
            className="mt-2 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
          >
            {(stores || []).map((store) => (
              <option key={store.store_id} value={store.store_id}>
                {store.store_name} ({store.store_id})
              </option>
            ))}
          </select>

          {error ? <p className="mt-3 text-xs text-rose-400">{errorMessage(error)}</p> : null}

          <button
            disabled={loading || submitting || !storeId}
            onClick={async () => {
              setSubmitting(true);
              try {
                await onLogin(storeId);
              } finally {
                setSubmitting(false);
              }
            }}
            className="mt-4 w-full rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-60"
          >
            {submitting ? 'Signing in...' : 'Sign in'}
          </button>
        </div>
      </div>
    </main>
  );
}

function RevenueChart({
  overview,
  loading,
}: {
  overview?: OverviewData;
  loading: boolean;
}) {
  const series = overview?.dailySeries || [];
  if (loading) {
    return <SkeletonBlock className="h-72 w-full" />;
  }
  if (!series.length) {
    return (
      <div className="flex h-72 items-center justify-center text-sm text-gray-400">
        No revenue data for this range.
      </div>
    );
  }

  return (
    <div className="h-72 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 12, right: 12, left: -18, bottom: 0 }}>
          <defs>
            <linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#06b6d4" stopOpacity={0.35} />
              <stop offset="100%" stopColor="#06b6d4" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="rgba(255,255,255,0.08)" vertical={false} />
          <XAxis dataKey="date" tick={{ fill: '#9ca3af', fontSize: 11 }} />
          <YAxis tick={{ fill: '#9ca3af', fontSize: 11 }} tickFormatter={(value) => `$${Math.round(value / 1000)}k`} />
          <Tooltip
            contentStyle={{ background: '#0b1020', border: '1px solid rgba(255,255,255,0.15)' }}
            formatter={(value: number) => [formatCurrency(value), 'Revenue']}
          />
          <Area type="monotone" dataKey="revenue" stroke="#22d3ee" strokeWidth={2.2} fill="url(#revenueFill)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function EventMixChart({
  overview,
  loading,
}: {
  overview?: OverviewData;
  loading: boolean;
}) {
  const data = overview
    ? [
        { key: 'page_view', label: 'Page View', value: overview.eventsByType.page_view },
        { key: 'add_to_cart', label: 'Add To Cart', value: overview.eventsByType.add_to_cart },
        { key: 'remove_from_cart', label: 'Remove', value: overview.eventsByType.remove_from_cart },
        { key: 'checkout_started', label: 'Checkout', value: overview.eventsByType.checkout_started },
        { key: 'purchase', label: 'Purchase', value: overview.eventsByType.purchase },
      ]
    : [];

  if (loading) {
    return <SkeletonBlock className="h-72 w-full" />;
  }
  if (!data.length || data.every((d) => d.value === 0)) {
    return (
      <div className="flex h-72 items-center justify-center text-sm text-gray-400">
        No event distribution available yet.
      </div>
    );
  }

  return (
    <div className="h-72 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 10, right: 10, left: -18, bottom: 0 }}>
          <CartesianGrid stroke="rgba(255,255,255,0.08)" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: '#9ca3af', fontSize: 11 }} />
          <YAxis tick={{ fill: '#9ca3af', fontSize: 11 }} />
          <Tooltip
            contentStyle={{ background: '#0b1020', border: '1px solid rgba(255,255,255,0.15)' }}
            formatter={(value: number) => [formatNumber(value), 'Events']}
          />
          <Bar dataKey="value" radius={[8, 8, 0, 0]}>
            {data.map((entry) => (
              <Cell
                key={entry.key}
                fill={
                  entry.key === 'purchase'
                    ? '#10b981'
                    : entry.key === 'checkout_started'
                    ? '#f59e0b'
                    : entry.key === 'remove_from_cart'
                    ? '#fb7185'
                    : entry.key === 'add_to_cart'
                    ? '#38bdf8'
                    : '#94a3b8'
                }
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function TopProductsChart({
  products,
  loading,
}: {
  products?: TopProduct[];
  loading: boolean;
}) {
  const data = (products || []).slice(0, 8).map((product) => ({
    id: product.product_id,
    name: productName(product.product_id),
    revenue: Number(product.revenue),
  }));

  if (loading) {
    return <SkeletonBlock className="h-72 w-full" />;
  }
  if (!data.length) {
    return (
      <div className="flex h-72 items-center justify-center text-sm text-gray-400">
        No top products in this range.
      </div>
    );
  }

  return (
    <div className="h-72 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 8, right: 10, left: 28, bottom: 8 }}>
          <CartesianGrid stroke="rgba(255,255,255,0.08)" horizontal={false} />
          <XAxis type="number" tick={{ fill: '#9ca3af', fontSize: 11 }} tickFormatter={(value) => `$${Math.round(value / 1000)}k`} />
          <YAxis type="category" dataKey="name" tick={{ fill: '#9ca3af', fontSize: 11 }} width={120} />
          <Tooltip
            contentStyle={{ background: '#0b1020', border: '1px solid rgba(255,255,255,0.15)' }}
            formatter={(value: number) => [formatCurrency(value), 'Revenue']}
          />
          <Bar dataKey="revenue" fill="#34d399" radius={[0, 8, 8, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function DashboardPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [preset, setPreset] = useState<Preset>('30d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [isSimulating, setIsSimulating] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [lastUpdateAt, setLastUpdateAt] = useState<string | null>(null);
  const unauthorizedHandledRef = useRef(false);

  const effectiveRange = useMemo(
    () => buildRange(preset, customFrom, customTo),
    [preset, customFrom, customTo],
  );

  useEffect(() => {
    const existing = readSession();
    if (existing) {
      setSession(existing);
    }
    if (typeof window !== 'undefined' && !localStorage.getItem('amboras_ingest_key')) {
      localStorage.setItem('amboras_ingest_key', '');
    }
  }, []);

  const {
    data: stores,
    isLoading: storesLoading,
    error: storesError,
  } = useSWR<StoreSummary[]>(
    !session ? swrKeys.stores() : null,
    () => fetchers.listStores(),
  );

  const isAuthenticated = Boolean(session);
  const authKeySuffix = session?.token || 'anonymous';

  const {
    data: overview,
    isLoading: overviewLoading,
    error: overviewError,
    mutate: mutateOverview,
  } = useSWR<OverviewData>(
    isAuthenticated ? `${swrKeys.overview(effectiveRange)}:${authKeySuffix}` : null,
    () => fetchers.overview(effectiveRange),
    {
      refreshInterval: 5000,
      shouldRetryOnError: (error) => !isUnauthorizedError(error),
    },
  );

  const {
    data: topProducts,
    isLoading: productsLoading,
    error: productsError,
    mutate: mutateProducts,
  } = useSWR<TopProduct[]>(
    isAuthenticated ? `${swrKeys.topProducts(effectiveRange)}:${authKeySuffix}` : null,
    () => fetchers.topProducts(effectiveRange),
    {
      refreshInterval: 12000,
      shouldRetryOnError: (error) => !isUnauthorizedError(error),
    },
  );

  const {
    data: recentFromApi,
    isLoading: recentLoading,
    error: recentError,
    mutate: mutateRecent,
  } = useSWR<RecentEvent[]>(
    isAuthenticated ? `${swrKeys.recentActivity(effectiveRange)}:${authKeySuffix}` : null,
    () => fetchers.recentActivity(effectiveRange, 20),
    {
      refreshInterval: 10000,
      shouldRetryOnError: (error) => !isUnauthorizedError(error),
    },
  );

  const { events: wsEvents, liveVisitors, connected } = useRealtimeEvents({
    storeId: session?.store.id || '',
    token: session?.token || '',
    enabled: isAuthenticated,
  });

  const recentEvents = useMemo(() => {
    const combined = [...wsEvents, ...(recentFromApi || [])];
    const seen = new Set<string>();
    return combined
      .filter((event) => {
        if (seen.has(event.event_id)) return false;
        seen.add(event.event_id);
        return true;
      })
      .slice(0, 20);
  }, [wsEvents, recentFromApi]);

  useEffect(() => {
    if (overview || topProducts || recentFromApi || wsEvents.length) {
      setLastUpdateAt(new Date().toISOString());
    }
  }, [overview, topProducts, recentFromApi, wsEvents.length]);

  useEffect(() => {
    if (!isAuthenticated) {
      unauthorizedHandledRef.current = false;
      return;
    }

    if (unauthorizedHandledRef.current) return;

    const hasUnauthorized =
      isUnauthorizedError(overviewError) ||
      isUnauthorizedError(productsError) ||
      isUnauthorizedError(recentError);

    if (!hasUnauthorized) return;

    unauthorizedHandledRef.current = true;
    clearSession();
    setSession(null);
    setAuthNotice('Session expired or invalid. Please sign in again.');
  }, [isAuthenticated, overviewError, productsError, recentError]);

  if (!isAuthenticated || !session) {
    return (
      <LoginScreen
        stores={stores}
        loading={storesLoading}
        error={authNotice || storesError}
        onLogin={async (storeId) => {
          try {
            const result = await fetchers.demoLogin(storeId);
            const nextSession: Session = { token: result.token, store: result.store };
            writeSession(nextSession);
            setAuthNotice(null);
            setSession(nextSession);
          } catch (error) {
            setAuthNotice(`Sign in failed. ${errorMessage(error)}`);
          }
        }}
      />
    );
  }

  const selectedFrom = overview?.selectedWindow?.from || overview?.selectedRange?.from || effectiveRange.from;
  const selectedTo = overview?.selectedWindow?.to || overview?.selectedRange?.to || effectiveRange.to;
  const selectedWindow = overview?.selectedWindow;
  const selectedMetrics =
    selectedWindow?.metrics ||
    overview?.month || {
      pageViews: 0,
      addToCarts: 0,
      removeFromCarts: 0,
      checkouts: 0,
      purchases: 0,
      revenue: 0,
    };
  const selectedWindowLabel =
    preset === 'today'
      ? 'Today'
      : preset === '7d'
      ? 'Last 7 Days'
      : preset === '30d'
      ? 'Last 30 Days'
      : 'Custom Range';
  const selectedConversionRate = selectedWindow?.conversionRate ?? overview?.conversionRate ?? 0;
  const totalEvents = overview?.totalEvents || 0;
  const liveDashboardSessions = Math.max(
    liveVisitors,
    overview?.live?.dashboardSessions ?? 0,
  );
  const storeActivity5m = overview?.live?.storeActivity5m ?? 0;
  const detailMetrics = overview?.detailMetrics;
  const hasHistoricalSpread = (overview?.dailySeries?.length || 0) > 1;
  const showSparseHistoryHint =
    !overviewLoading &&
    preset !== 'today' &&
    !!overview &&
    !hasHistoricalSpread;
  const triggerSimulation = async () => {
    setIsSimulating(true);
    try {
      // Seed recent history so today/7d/30d visibly diverge, then continue live stream.
      await fetchers.simulate(session.store.id, 30, 200, 14);
    } finally {
      setTimeout(() => {
        setIsSimulating(false);
        mutateRecent();
        mutateOverview();
        mutateProducts();
      }, 900);
    }
  };

  return (
    <main className="min-h-screen bg-[#06070d] px-4 py-5 md:px-8 md:py-7">
      <header className="mb-5 rounded-2xl border border-white/10 bg-gradient-to-r from-cyan-700/20 via-slate-800/40 to-emerald-700/20 p-4 md:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-white md:text-3xl">Store Analytics Dashboard</h1>
            <p className="mt-1 text-sm text-slate-300">
              {session.store.name} ({session.store.id})
            </p>
            <p className="mt-1 text-xs text-slate-300/80">
              {connected ? 'Live stream connected' : 'Live stream disconnected, fallback polling active'} • Last update:{' '}
              {lastUpdateAt ? timeAgo(lastUpdateAt) : 'waiting for data'}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              disabled={isSimulating}
              onClick={triggerSimulation}
              className="rounded-md bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
            >
              {isSimulating ? 'Simulating...' : 'Simulate Traffic'}
            </button>
            {(['today', '7d', '30d', 'custom'] as Preset[]).map((nextPreset) => (
              <button
                key={nextPreset}
                onClick={() => setPreset(nextPreset)}
                className={`rounded-md px-3 py-1 text-xs font-semibold ${
                  nextPreset === preset
                    ? 'bg-cyan-500 text-slate-900'
                    : 'border border-white/15 bg-white/5 text-gray-200'
                }`}
              >
                {nextPreset.toUpperCase()}
              </button>
            ))}
            <button
              onClick={() => {
                clearSession();
                setSession(null);
              }}
              className="rounded-md border border-white/20 px-3 py-1 text-xs text-gray-200"
            >
              Logout
            </button>
          </div>
        </div>
      </header>

      {preset === 'custom' ? (
        <section className="mb-4 grid grid-cols-1 gap-3 rounded-xl border border-white/10 bg-white/5 p-3 md:grid-cols-2">
          <label className="text-xs text-gray-300">
            From
            <input
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="mt-1 w-full rounded-md border border-white/15 bg-black/35 px-2 py-1.5 text-sm text-white"
            />
          </label>
          <label className="text-xs text-gray-300">
            To
            <input
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="mt-1 w-full rounded-md border border-white/15 bg-black/35 px-2 py-1.5 text-sm text-white"
            />
          </label>
        </section>
      ) : null}

      {showSparseHistoryHint ? (
        <section className="mb-4 rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 text-xs text-amber-100">
          Historical data is sparse in this range, so preset values may look similar. Use{' '}
          <span className="font-semibold text-amber-200">Simulate Traffic</span> to seed past days and reveal trend differences.
        </section>
      ) : null}

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={`Revenue (${selectedWindowLabel})`}
          value={formatCurrency(selectedMetrics.revenue || 0)}
          helper={`Range ${selectedFrom} → ${selectedTo}`}
          accent="text-emerald-300"
          loading={overviewLoading}
        />
        <KpiCard
          label={`Page Views (${selectedWindowLabel})`}
          value={formatNumber(selectedMetrics.pageViews || 0)}
          loading={overviewLoading}
        />
        <KpiCard
          label={`Purchases (${selectedWindowLabel})`}
          value={formatNumber(selectedMetrics.purchases || 0)}
          loading={overviewLoading}
        />
        <KpiCard
          label={`Conversion (${selectedWindowLabel})`}
          value={formatPercent(selectedConversionRate)}
          loading={overviewLoading}
        />
        <KpiCard
          label="AOV"
          value={formatCurrency(detailMetrics?.aov || 0)}
          loading={overviewLoading}
        />
        <KpiCard
          label="Revenue / Visitor"
          value={formatCurrency(detailMetrics?.revenuePerVisitor || 0)}
          loading={overviewLoading}
        />
        <KpiCard
          label="Total Events (Range)"
          value={formatNumber(totalEvents)}
          loading={overviewLoading}
        />
        <KpiCard
          label="Live Dashboard Sessions"
          value={formatNumber(liveDashboardSessions)}
          helper={connected ? 'Socket-connected dashboard viewers' : 'Socket reconnecting'}
          accent={connected ? 'text-cyan-300' : 'text-amber-300'}
        />
        <KpiCard
          label="Live Store Activity (5m)"
          value={formatNumber(storeActivity5m)}
          helper="Rolling page_view count from store traffic"
          accent="text-emerald-300"
          loading={overviewLoading}
        />
      </section>

      <section className="mt-3 rounded-xl border border-white/10 bg-white/5 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">Revenue Snapshot</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-white/10 bg-black/20 p-2">
            <p className="text-[11px] text-gray-400">Today</p>
            <p className="text-sm font-semibold text-emerald-300">
              {formatCurrency(overview?.today.revenue || 0)}
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-2">
            <p className="text-[11px] text-gray-400">Week</p>
            <p className="text-sm font-semibold text-emerald-300">
              {formatCurrency(overview?.week.revenue || 0)}
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-2">
            <p className="text-[11px] text-gray-400">Month</p>
            <p className="text-sm font-semibold text-emerald-300">
              {formatCurrency(overview?.month.revenue || 0)}
            </p>
          </div>
        </div>
      </section>

      <div className="mt-3">
        <ErrorCard title="Overview request failed" error={overviewError} onRetry={() => mutateOverview()} />
      </div>

      <section className="mt-5 grid grid-cols-1 gap-4 2xl:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-semibold text-gray-200">Revenue Trend</h2>
          <p className="text-xs text-gray-400">Daily revenue across selected date range</p>
          <div className="mt-3">
            <RevenueChart overview={overview} loading={overviewLoading} />
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-semibold text-gray-200">Event Funnel Mix</h2>
          <p className="text-xs text-gray-400">Total events by type in selected range</p>
          <div className="mt-3">
            <EventMixChart overview={overview} loading={overviewLoading} />
          </div>
        </div>
      </section>

      <section className="mt-5 rounded-2xl border border-white/10 bg-white/5 p-4">
        <h2 className="text-sm font-semibold text-gray-200">Funnel & Unit Economics</h2>
        <p className="text-xs text-gray-400">Detailed conversion and monetization metrics for selected range</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-xs text-gray-400">Add-To-Cart Rate</p>
            <p className="mt-1 text-lg font-semibold text-cyan-300">
              {formatPercent(detailMetrics?.addToCartRate)}
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              {formatNumber(selectedMetrics.addToCarts)} of {formatNumber(selectedMetrics.pageViews)} page views
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-xs text-gray-400">Checkout Start Rate</p>
            <p className="mt-1 text-lg font-semibold text-amber-300">
              {formatPercent(detailMetrics?.checkoutStartRate)}
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              {formatNumber(selectedMetrics.checkouts)} checkouts from {formatNumber(selectedMetrics.addToCarts)} carts
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-xs text-gray-400">Purchase Completion Rate</p>
            <p className="mt-1 text-lg font-semibold text-emerald-300">
              {formatPercent(detailMetrics?.purchaseRate)}
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              {formatNumber(selectedMetrics.purchases)} purchases from {formatNumber(selectedMetrics.checkouts)} checkouts
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-xs text-gray-400">Cart Abandonment Rate</p>
            <p className="mt-1 text-lg font-semibold text-rose-300">
              {formatPercent(detailMetrics?.cartAbandonmentRate)}
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              Drop-off between add_to_cart and purchase
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-xs text-gray-400">Average Order Value</p>
            <p className="mt-1 text-lg font-semibold text-emerald-300">
              {formatCurrency(detailMetrics?.aov || 0)}
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              Revenue per completed purchase
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-xs text-gray-400">Revenue Per Visitor</p>
            <p className="mt-1 text-lg font-semibold text-violet-300">
              {formatCurrency(detailMetrics?.revenuePerVisitor || 0)}
            </p>
            <p className="mt-1 text-[11px] text-gray-500">
              Revenue divided by page views
            </p>
          </div>
        </div>
      </section>

      <section className="mt-5 grid grid-cols-1 gap-4 2xl:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <h2 className="text-sm font-semibold text-gray-200">Top Products by Revenue</h2>
          <p className="text-xs text-gray-400">Highest revenue contributors in selected range</p>
          <div className="mt-3">
            <TopProductsChart products={topProducts} loading={productsLoading} />
          </div>
          <div className="mt-3">
            <ErrorCard title="Top products request failed" error={productsError} onRetry={() => mutateProducts()} />
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
          <div className="mb-3">
            <div>
              <h2 className="text-sm font-semibold text-gray-200">Recent Activity</h2>
              <p className="text-xs text-gray-400">Most recent 20 events (live + API merged)</p>
            </div>
          </div>

          {recentLoading && !recentEvents.length ? (
            <div className="space-y-2">
              <SkeletonBlock className="h-14 w-full" />
              <SkeletonBlock className="h-14 w-full" />
              <SkeletonBlock className="h-14 w-full" />
            </div>
          ) : !recentEvents.length ? (
            <div className="rounded-lg border border-white/10 bg-black/20 p-4 text-sm text-gray-400">
              No recent activity in selected range.
            </div>
          ) : (
            <ul className="max-h-[430px] space-y-2 overflow-y-auto pr-1">
              {recentEvents.map((event) => (
                <li key={event.event_id} className="rounded-lg border border-white/10 bg-black/30 px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-medium text-white">{event.event_type}</p>
                    <p className="text-xs text-gray-400">{timeAgo(event.created_at)}</p>
                  </div>
                  <p className="truncate text-xs text-gray-500">{event.event_id}</p>
                  {Number(event.amount) > 0 ? (
                    <p className="text-sm font-semibold text-emerald-300">
                      {formatCurrency(event.amount)}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-3">
            <ErrorCard title="Recent activity request failed" error={recentError} onRetry={() => mutateRecent()} />
          </div>
        </div>
      </section>
    </main>
  );
}

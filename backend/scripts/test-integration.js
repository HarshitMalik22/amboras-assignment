#!/usr/bin/env node
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const API_BASE = process.env.API_BASE || 'http://localhost:4000';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function eventually(assertion, { timeoutMs = 10000, intervalMs = 250, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError = null;

  while (Date.now() - started <= timeoutMs) {
    try {
      await assertion();
      return;
    } catch (error) {
      lastError = error;
      await sleep(intervalMs);
    }
  }

  throw new Error(`Timed out waiting for ${label}: ${String(lastError)}`);
}

async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  return { status: response.status, text, json };
}

async function tokenFor(storeId) {
  const response = await request('/api/v1/auth/demo-login', {
    method: 'POST',
    body: { store_id: storeId },
  });

  assert.equal(response.status, 201, `demo-login failed for ${storeId}: ${response.text}`);
  assert.ok(response.json?.token, `missing token for ${storeId}`);
  return response.json.token;
}

async function testAuthRequired() {
  const response = await request('/api/v1/analytics/overview');
  assert.equal(response.status, 401, `expected 401 without auth, got ${response.status}`);
}

async function testTenantIsolation(tokenAlpha) {
  const forced = await request('/api/v1/analytics/overview?store_id=store_beta', { token: tokenAlpha });
  const normal = await request('/api/v1/analytics/overview', { token: tokenAlpha });

  assert.equal(normal.status, 200, `normal overview failed: ${normal.text}`);

  if (forced.status === 400) {
    return;
  }

  assert.equal(forced.status, 200, `unexpected status for forged store query: ${forced.status}`);
  assert.deepEqual(forced.json, normal.json, 'tenant override changed analytics payload');
}

async function testValidation(tokenAlpha) {
  const badLimit = await request('/api/v1/analytics/top-products?limit=999', { token: tokenAlpha });
  assert.equal(badLimit.status, 400, `expected 400 for bad limit, got ${badLimit.status}`);

  const badDate = await request('/api/v1/analytics/overview?from=bad-date', { token: tokenAlpha });
  assert.equal(badDate.status, 400, `expected 400 for bad date, got ${badDate.status}`);

  const hugeRange = await request('/api/v1/analytics/overview?from=2026-01-01&to=2026-12-31', {
    token: tokenAlpha,
  });
  assert.equal(hugeRange.status, 400, `expected 400 for huge range, got ${hugeRange.status}`);
}

async function testContractShape(tokenAlpha) {
  const today = new Date().toISOString().slice(0, 10);
  const overview = await request(`/api/v1/analytics/overview?from=${today}&to=${today}`, { token: tokenAlpha });
  assert.equal(overview.status, 200, `overview failed: ${overview.text}`);

  const payload = overview.json || {};
  assert.ok(payload.today && payload.week && payload.month, 'overview missing period buckets');
  assert.ok(payload.eventsByType, 'overview missing eventsByType');
  assert.ok(payload.eventsByType.remove_from_cart !== undefined, 'missing remove_from_cart count');
  assert.ok(Array.isArray(payload.dailySeries), 'overview missing dailySeries');
  assert.equal(typeof payload.conversionRate, 'number', 'conversionRate should be number');
  assert.ok(payload.selectedWindow, 'overview missing selectedWindow');
  assert.ok(payload.live, 'overview missing live');
  assert.ok(payload.detailMetrics, 'overview missing detailMetrics');
  assert.equal(typeof payload.live.dashboardSessions, 'number', 'live.dashboardSessions should be number');
  assert.equal(typeof payload.live.storeActivity5m, 'number', 'live.storeActivity5m should be number');
  assert.equal(typeof payload.detailMetrics.aov, 'number', 'detailMetrics.aov should be number');
  assert.equal(typeof payload.detailMetrics.purchaseRate, 'number', 'detailMetrics.purchaseRate should be number');

  const top = await request('/api/v1/analytics/top-products?limit=10', { token: tokenAlpha });
  assert.equal(top.status, 200, `top-products failed: ${top.text}`);
  assert.ok(Array.isArray(top.json), 'top-products must return array');
  assert.ok(top.json.length <= 10, 'top-products length exceeded 10');

  const recent = await request('/api/v1/analytics/recent-activity?limit=20', { token: tokenAlpha });
  assert.equal(recent.status, 200, `recent-activity failed: ${recent.text}`);
  assert.ok(Array.isArray(recent.json), 'recent-activity must return array');
  assert.ok(recent.json.length <= 20, 'recent-activity length exceeded 20');
}

async function testRangeDifferences(tokenAlpha) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const old = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const oldDate = old.toISOString().slice(0, 10);

  const oldEventId = `evt_old_${randomUUID()}`;
  const oldEventResponse = await request('/api/v1/events', {
    method: 'POST',
    body: {
      event_id: oldEventId,
      store_id: 'store_alpha',
      event_type: 'page_view',
      timestamp: `${oldDate}T12:34:56.000Z`,
      data: {},
    },
  });
  assert.equal(oldEventResponse.status, 202, `old event ingest failed: ${oldEventResponse.text}`);

  const thirtyFrom = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await eventually(
    async () => {
      const todayOverview = await request(`/api/v1/analytics/overview?from=${today}&to=${today}`, {
        token: tokenAlpha,
      });
      assert.equal(todayOverview.status, 200, `today overview failed: ${todayOverview.text}`);

      const thirtyOverview = await request(
        `/api/v1/analytics/overview?from=${thirtyFrom}&to=${today}`,
        { token: tokenAlpha },
      );
      assert.equal(thirtyOverview.status, 200, `30d overview failed: ${thirtyOverview.text}`);

      const todayPageViews = Number(todayOverview.json?.selectedWindow?.metrics?.pageViews ?? 0);
      const thirtyPageViews = Number(thirtyOverview.json?.selectedWindow?.metrics?.pageViews ?? 0);
      assert.ok(
        thirtyPageViews > todayPageViews,
        `expected 30d pageViews (${thirtyPageViews}) to exceed today (${todayPageViews}) after historical insert`,
      );

      const seriesLen = Number(thirtyOverview.json?.dailySeries?.length ?? 0);
      assert.ok(seriesLen >= 2, `expected dailySeries length >= 2, got ${seriesLen}`);
    },
    { label: 'historical event propagation' },
  );
}

async function testCalendarWindowSemantics(tokenBeta) {
  const now = new Date();
  const old = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const oldDate = old.toISOString().slice(0, 10);

  const before = await request('/api/v1/analytics/overview', { token: tokenBeta });
  assert.equal(before.status, 200, `pre-calendar-window overview failed: ${before.text}`);

  const beforeTodayPageViews = Number(before.json?.today?.pageViews ?? 0);
  const beforeWeekPageViews = Number(before.json?.week?.pageViews ?? 0);
  const beforeMonthPageViews = Number(before.json?.month?.pageViews ?? 0);
  const beforeSelectedPageViews = Number(before.json?.selectedWindow?.metrics?.pageViews ?? 0);

  const oldEventResponse = await request('/api/v1/events', {
    method: 'POST',
    body: {
      event_id: `evt_sparse_${randomUUID()}`,
      store_id: 'store_beta',
      event_type: 'page_view',
      timestamp: `${oldDate}T08:00:00.000Z`,
      data: {},
    },
  });
  assert.equal(oldEventResponse.status, 202, `sparse-day event ingest failed: ${oldEventResponse.text}`);

  await eventually(
    async () => {
      const after = await request('/api/v1/analytics/overview', { token: tokenBeta });
      assert.equal(after.status, 200, `post-calendar-window overview failed: ${after.text}`);

      const afterTodayPageViews = Number(after.json?.today?.pageViews ?? 0);
      const afterWeekPageViews = Number(after.json?.week?.pageViews ?? 0);
      const afterMonthPageViews = Number(after.json?.month?.pageViews ?? 0);
      const afterSelectedPageViews = Number(after.json?.selectedWindow?.metrics?.pageViews ?? 0);

      assert.equal(
        afterTodayPageViews,
        beforeTodayPageViews,
        'today bucket should only include events from current UTC day',
      );
      assert.equal(
        afterWeekPageViews,
        beforeWeekPageViews,
        'week bucket should only include events from last 7 UTC calendar days',
      );
      assert.equal(
        afterMonthPageViews,
        beforeMonthPageViews + 1,
        'month bucket should include sparse-day event inside last 30 UTC calendar days',
      );
      assert.equal(
        afterSelectedPageViews,
        beforeSelectedPageViews + 1,
        'selectedWindow metrics should include sparse-day event in default 30-day range',
      );
    },
    { label: 'calendar window propagation' },
  );
}

async function testIdempotency(tokenAlpha) {
  const today = new Date().toISOString().slice(0, 10);
  const before = await request(`/api/v1/analytics/overview?from=${today}&to=${today}`, { token: tokenAlpha });
  assert.equal(before.status, 200, `pre-idempotency overview failed: ${before.text}`);

  const eventId = `evt_dup_${randomUUID()}`;
  const nowIso = new Date().toISOString();
  const amount = 123.45;
  const ingestBody = {
    event_id: eventId,
    store_id: 'store_alpha',
    event_type: 'purchase',
    timestamp: nowIso,
    data: {
      product_id: 'prod_smart_watch',
      amount,
      currency: 'USD',
    },
  };

  const first = await request('/api/v1/events', { method: 'POST', body: ingestBody });
  assert.equal(first.status, 202, `first ingest failed: ${first.text}`);

  const second = await request('/api/v1/events', { method: 'POST', body: ingestBody });
  assert.equal(second.status, 202, `duplicate ingest failed: ${second.text}`);

  await eventually(
    async () => {
      const after = await request(`/api/v1/analytics/overview?from=${today}&to=${today}`, { token: tokenAlpha });
      assert.equal(after.status, 200, `post-idempotency overview failed: ${after.text}`);

      const beforePurchases = Number(before.json?.today?.purchases ?? 0);
      const afterPurchases = Number(after.json?.today?.purchases ?? 0);
      const beforeRevenue = Number(before.json?.today?.revenue ?? 0);
      const afterRevenue = Number(after.json?.today?.revenue ?? 0);

      assert.equal(afterPurchases, beforePurchases + 1, 'duplicate event incremented purchases more than once');
      assert.ok(
        Math.abs(afterRevenue - (beforeRevenue + amount)) < 0.0001,
        'duplicate event incremented revenue more than once',
      );
    },
    { label: 'idempotency propagation' },
  );
}

async function main() {
  const tokenAlpha = await tokenFor('store_alpha');
  const tokenBeta = await tokenFor('store_beta');

  await testAuthRequired();
  await testTenantIsolation(tokenAlpha);
  await testValidation(tokenAlpha);
  await testContractShape(tokenAlpha);
  await testRangeDifferences(tokenAlpha);
  await testCalendarWindowSemantics(tokenBeta);
  await testIdempotency(tokenAlpha);

  console.log('Integration tests passed: auth, tenant isolation, validation, contract, idempotency');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

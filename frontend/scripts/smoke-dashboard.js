#!/usr/bin/env node
const assert = require('node:assert/strict');

const FRONTEND_BASE = process.env.FRONTEND_BASE || 'http://localhost:3000';

async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${FRONTEND_BASE}${path}`, {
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

async function main() {
  const page = await request('/');
  assert.equal(page.status, 200, `expected / to return 200, got ${page.status}`);
  assert.ok(page.text.includes('Amboras Analytics'), 'homepage did not render dashboard app shell');

  const stores = await request('/api/v1/auth/stores');
  assert.equal(stores.status, 200, `stores request failed: ${stores.text}`);
  assert.ok(Array.isArray(stores.json), 'stores response must be an array');
  assert.ok(stores.json.length > 0, 'stores list is empty');

  const login = await request('/api/v1/auth/demo-login', {
    method: 'POST',
    body: { store_id: stores.json[0].store_id },
  });
  assert.equal(login.status, 201, `demo-login failed: ${login.text}`);
  assert.ok(login.json?.token, 'demo-login token missing');

  const overview = await request('/api/v1/analytics/overview', { token: login.json.token });
  assert.equal(overview.status, 200, `overview through frontend rewrite failed: ${overview.text}`);
  assert.ok(overview.json?.eventsByType, 'overview missing eventsByType');
  assert.ok(overview.json?.selectedWindow, 'overview missing selectedWindow');
  assert.ok(overview.json?.live, 'overview missing live');
  assert.ok(overview.json?.detailMetrics, 'overview missing detailMetrics');

  console.log('Frontend smoke passed: page render + rewrite proxy + authenticated analytics');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

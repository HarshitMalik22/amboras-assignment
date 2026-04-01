#!/usr/bin/env node
const assert = require('node:assert/strict');
require('reflect-metadata');

const { normalizeDateRange } = require('../dist/analytics/analytics-query.dto');
const { TokenService } = require('../dist/auth/token.service');

function testNormalizeDateRange() {
  const exact = normalizeDateRange({ from: '2026-03-01', to: '2026-03-07' });
  assert.equal(exact.from, '2026-03-01');
  assert.equal(exact.to, '2026-03-07');

  const defaulted = normalizeDateRange({}, 7, 90);
  assert.equal(typeof defaulted.from, 'string');
  assert.equal(typeof defaulted.to, 'string');

  assert.throws(
    () => normalizeDateRange({ from: '2026-03-10', to: '2026-03-01' }),
    /from must be earlier/,
  );

  assert.throws(
    () => normalizeDateRange({ from: '2026-01-01', to: '2026-06-01' }, 30, 90),
    /date range cannot exceed 90 days/,
  );
}

function testTokenService() {
  process.env.AUTH_JWT_SECRET = 'unit-test-secret';
  const tokenService = new TokenService();

  const token = tokenService.sign({ store_id: 'store_alpha', owner_email: 'owner@alpha.test' }, 60);
  const payload = tokenService.verify(token);
  assert.equal(payload.store_id, 'store_alpha');
  assert.equal(payload.owner_email, 'owner@alpha.test');

  const expiredToken = tokenService.sign({ store_id: 'store_alpha' }, -1);
  assert.throws(() => tokenService.verify(expiredToken), /expired/i);

  const parts = token.split('.');
  const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.tampered-signature`;
  assert.throws(() => tokenService.verify(tampered), /signature/i);
}

function main() {
  testNormalizeDateRange();
  testTokenService();
  console.log('Unit tests passed: normalizeDateRange + TokenService');
}

main();

#!/usr/bin/env node
/* eslint-disable no-console */
const { randomUUID } = require('crypto');
const fs = require('fs');
const { performance } = require('perf_hooks');
const { createClient } = require('redis');

const DEFAULTS = {
  apiBase: 'http://localhost:4000',
  workerHealthUrl: 'http://localhost:4010/health/ready',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  eventsPerMin: 10_000,
  durationSec: 900,
  batchSize: 100,
  producers: 8,
  stores: ['store_alpha', 'store_beta', 'store_gamma'],
  seedDays: 0,
  sampleIntervalMs: 5_000,
  reportFile: '/tmp/amboras-ingest-report.json',
  healthFailThreshold: 3,
  successRateThreshold: 99,
  lagRecoverRatio: 0.35,
  lagRecoverFloor: 500,
  injectPoisonCount: 0,
};

const PRODUCTS = [
  { id: 'prod_sneakers_pro', price: 129.99 },
  { id: 'prod_wireless_buds', price: 79.99 },
  { id: 'prod_yoga_mat', price: 49.99 },
  { id: 'prod_protein_shake', price: 59.99 },
  { id: 'prod_laptop_stand', price: 39.99 },
  { id: 'prod_water_bottle', price: 34.99 },
  { id: 'prod_resistance_band', price: 24.99 },
  { id: 'prod_foam_roller', price: 29.99 },
  { id: 'prod_running_shorts', price: 44.99 },
  { id: 'prod_smart_watch', price: 199.99 },
];

const EVENT_WEIGHTS = [
  { type: 'page_view', weight: 55 },
  { type: 'add_to_cart', weight: 25 },
  { type: 'remove_from_cart', weight: 8 },
  { type: 'checkout_started', weight: 7 },
  { type: 'purchase', weight: 5 },
];

const STREAMS = {
  ingest: 'events:ingest',
  retry: 'events:retry',
  dlq: 'events:dlq',
};

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      parsed[key] = true;
      continue;
    }
    parsed[key] = next;
    i += 1;
  }
  return parsed;
}

function asInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function pickEventType() {
  const total = EVENT_WEIGHTS.reduce((sum, item) => sum + item.weight, 0);
  let remainder = Math.random() * total;
  for (const item of EVENT_WEIGHTS) {
    remainder -= item.weight;
    if (remainder <= 0) return item.type;
  }
  return 'page_view';
}

function randomTimestampWithinDays(days) {
  const now = Date.now();
  const windowMs = days * 24 * 60 * 60 * 1000;
  const offset = Math.floor(Math.random() * windowMs);
  return new Date(now - offset).toISOString();
}

function buildEvent(storeId, seedDays) {
  const eventType = pickEventType();
  const product = PRODUCTS[Math.floor(Math.random() * PRODUCTS.length)];
  const event = {
    event_id: randomUUID(),
    store_id: storeId,
    event_type: eventType,
    data: {},
  };

  if (
    eventType === 'add_to_cart' ||
    eventType === 'remove_from_cart' ||
    eventType === 'purchase'
  ) {
    event.data.product_id = product.id;
  }
  if (eventType === 'purchase') {
    event.data.amount = product.price;
    event.data.currency = 'USD';
  }
  if (seedDays > 0) {
    event.timestamp = randomTimestampWithinDays(seedDays);
  }
  return event;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function jsonOrNull(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function getConfig() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Usage: node scripts/benchmark-ingest.js [options]

Options:
  --api-base <url>              API base URL (default: ${DEFAULTS.apiBase})
  --worker-health-url <url>     Worker health URL (default: ${DEFAULTS.workerHealthUrl})
  --redis-url <url>             Redis URL (default: ${DEFAULTS.redisUrl})
  --events-per-min <n>          Target events/min (default: ${DEFAULTS.eventsPerMin})
  --duration-sec <n>            Duration in seconds (default: ${DEFAULTS.durationSec})
  --batch-size <n>              Events per request (default: ${DEFAULTS.batchSize})
  --producers <n>               Producer workers (default: ${DEFAULTS.producers})
  --stores <a,b,c>              Comma-separated stores (default: ${DEFAULTS.stores.join(',')})
  --seed-days <n>               Randomize timestamps in past N days (default: ${DEFAULTS.seedDays})
  --sample-interval-ms <n>      Sampling interval ms (default: ${DEFAULTS.sampleIntervalMs})
  --report-file <path>          JSON output file (default: ${DEFAULTS.reportFile})
  --inject-poison-count <n>     Inject malformed stream payloads (default: 0)
`);
    process.exit(0);
  }

  const stores = String(args.stores || DEFAULTS.stores.join(','))
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  return {
    apiBase: String(args['api-base'] || DEFAULTS.apiBase).replace(/\/+$/, ''),
    workerHealthUrl: String(args['worker-health-url'] || DEFAULTS.workerHealthUrl),
    redisUrl: String(args['redis-url'] || DEFAULTS.redisUrl),
    eventsPerMin: asInt(args['events-per-min'], DEFAULTS.eventsPerMin),
    durationSec: asInt(args['duration-sec'], DEFAULTS.durationSec),
    batchSize: Math.max(1, asInt(args['batch-size'], DEFAULTS.batchSize)),
    producers: Math.max(1, asInt(args.producers, DEFAULTS.producers)),
    stores: stores.length ? stores : DEFAULTS.stores,
    seedDays: Math.max(0, asInt(args['seed-days'], DEFAULTS.seedDays)),
    sampleIntervalMs: Math.max(1000, asInt(args['sample-interval-ms'], DEFAULTS.sampleIntervalMs)),
    reportFile: String(args['report-file'] || DEFAULTS.reportFile),
    healthFailThreshold: DEFAULTS.healthFailThreshold,
    successRateThreshold: DEFAULTS.successRateThreshold,
    lagRecoverRatio: DEFAULTS.lagRecoverRatio,
    lagRecoverFloor: DEFAULTS.lagRecoverFloor,
    injectPoisonCount: Math.max(0, asInt(args['inject-poison-count'], DEFAULTS.injectPoisonCount)),
  };
}

async function checkHealth(url) {
  try {
    const response = await fetch(url, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

async function main() {
  const config = getConfig();
  const startedAt = new Date();
  const startedPerf = performance.now();
  const deadlinePerf = startedPerf + config.durationSec * 1000;

  console.log('Starting ingest benchmark with config:');
  console.log(JSON.stringify(config, null, 2));

  const redis = createClient({ url: config.redisUrl });
  redis.on('error', (error) => {
    console.error(`redis error: ${String(error)}`);
  });
  await redis.connect();

  if (config.injectPoisonCount > 0) {
    const now = Date.now();
    for (let i = 0; i < config.injectPoisonCount; i += 1) {
      await redis.xAdd(STREAMS.ingest, '*', {
        payload: '{not-valid-json',
        request_id: `poison-${randomUUID()}`,
        attempt: '0',
        enqueued_at: String(now),
        next_attempt_at: String(now),
      });
    }
    console.log(`Injected poison messages: ${config.injectPoisonCount}`);
  }

  const metrics = {
    attemptedEvents: 0,
    acceptedEvents: 0,
    requestsTotal: 0,
    requestsOk: 0,
    requestsError: 0,
    statusCounts: {},
    latencyMs: [],
    errorSamples: [],
    maxConsecutiveApiHealthFails: 0,
    maxConsecutiveWorkerHealthFails: 0,
  };

  const samples = [];
  let running = true;
  let apiHealthFailStreak = 0;
  let workerHealthFailStreak = 0;
  let peakLag = 0;
  let maxDlq = 0;

  const sampler = setInterval(async () => {
    try {
      const [apiReady, workerReady, ingestLag, retryLag, dlqLag] = await Promise.all([
        checkHealth(`${config.apiBase}/api/v1/health/ready`),
        checkHealth(config.workerHealthUrl),
        redis.xLen(STREAMS.ingest),
        redis.xLen(STREAMS.retry),
        redis.xLen(STREAMS.dlq),
      ]);

      apiHealthFailStreak = apiReady ? 0 : apiHealthFailStreak + 1;
      workerHealthFailStreak = workerReady ? 0 : workerHealthFailStreak + 1;
      metrics.maxConsecutiveApiHealthFails = Math.max(
        metrics.maxConsecutiveApiHealthFails,
        apiHealthFailStreak,
      );
      metrics.maxConsecutiveWorkerHealthFails = Math.max(
        metrics.maxConsecutiveWorkerHealthFails,
        workerHealthFailStreak,
      );

      const totalLag = ingestLag + retryLag;
      peakLag = Math.max(peakLag, totalLag);
      maxDlq = Math.max(maxDlq, dlqLag);

      samples.push({
        ts: new Date().toISOString(),
        elapsedSec: Number(((performance.now() - startedPerf) / 1000).toFixed(1)),
        apiReady,
        workerReady,
        streamLag: { ingest: ingestLag, retry: retryLag, dlq: dlqLag, total: totalLag },
      });
    } catch (error) {
      samples.push({
        ts: new Date().toISOString(),
        elapsedSec: Number(((performance.now() - startedPerf) / 1000).toFixed(1)),
        sampleError: String(error),
      });
    }
  }, config.sampleIntervalMs);

  async function runProducer(producerIndex) {
    const perProducerEventsPerSec = config.eventsPerMin / 60 / config.producers;
    const intervalMs = Math.max(
      5,
      (config.batchSize / Math.max(perProducerEventsPerSec, 0.0001)) * 1000,
    );

    let nextDue = performance.now();
    let requestCount = 0;

    while (running) {
      const now = performance.now();
      if (now < nextDue) {
        await sleep(nextDue - now);
      }
      if (!running || performance.now() >= deadlinePerf) {
        break;
      }

      const batch = Array.from({ length: config.batchSize }, (_, idx) => {
        const storeIdx = (producerIndex + requestCount + idx) % config.stores.length;
        return buildEvent(config.stores[storeIdx], config.seedDays);
      });
      requestCount += 1;

      metrics.attemptedEvents += batch.length;
      const t0 = performance.now();
      let status = 'network_error';
      try {
        const response = await fetch(`${config.apiBase}/api/v1/events/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: batch }),
        });
        status = String(response.status);

        const body = await jsonOrNull(response);
        if (response.status === 202) {
          metrics.requestsOk += 1;
          metrics.acceptedEvents += Number(body?.accepted ?? 0);
        } else {
          metrics.requestsError += 1;
          if (metrics.errorSamples.length < 12) {
            metrics.errorSamples.push({
              status: response.status,
              body,
            });
          }
        }
      } catch (error) {
        metrics.requestsError += 1;
        if (metrics.errorSamples.length < 12) {
          metrics.errorSamples.push({ status: 'network_error', error: String(error) });
        }
      } finally {
        metrics.requestsTotal += 1;
        metrics.statusCounts[status] = (metrics.statusCounts[status] || 0) + 1;
        metrics.latencyMs.push(performance.now() - t0);
      }

      nextDue += intervalMs;
    }
  }

  const producerTasks = Array.from({ length: config.producers }, (_, index) =>
    runProducer(index),
  );

  while (performance.now() < deadlinePerf) {
    await sleep(100);
  }
  running = false;
  await Promise.all(producerTasks);
  clearInterval(sampler);

  const endedAt = new Date();
  const elapsedSec = (performance.now() - startedPerf) / 1000;
  const successRate = metrics.requestsTotal
    ? (metrics.requestsOk / metrics.requestsTotal) * 100
    : 0;
  const achievedEventsPerMin = elapsedSec > 0 ? (metrics.attemptedEvents / elapsedSec) * 60 : 0;
  const acceptedEventsPerMin = elapsedSec > 0 ? (metrics.acceptedEvents / elapsedSec) * 60 : 0;

  const trailing = samples.slice(-3).map((sample) => sample.streamLag?.total || 0);
  const trailingLag = mean(trailing);
  const lagRecoverThreshold = Math.max(
    config.lagRecoverFloor,
    peakLag * config.lagRecoverRatio,
  );

  const slo = {
    ingestSuccessRate: {
      pass: successRate >= config.successRateThreshold,
      value: Number(successRate.toFixed(3)),
      threshold: config.successRateThreshold,
    },
    lagRecoveredNearEnd: {
      pass: trailingLag <= lagRecoverThreshold,
      value: Number(trailingLag.toFixed(3)),
      threshold: Number(lagRecoverThreshold.toFixed(3)),
      peakLag,
    },
    dlqZero: {
      pass: maxDlq === 0,
      value: maxDlq,
      threshold: 0,
    },
    healthStable: {
      pass:
        metrics.maxConsecutiveApiHealthFails < config.healthFailThreshold &&
        metrics.maxConsecutiveWorkerHealthFails < config.healthFailThreshold,
      value: {
        apiMaxConsecutiveFails: metrics.maxConsecutiveApiHealthFails,
        workerMaxConsecutiveFails: metrics.maxConsecutiveWorkerHealthFails,
      },
      threshold: config.healthFailThreshold,
    },
  };

  const overallPass = Object.values(slo).every((result) => result.pass);
  const report = {
    config,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationSec: Number(elapsedSec.toFixed(3)),
    requestMetrics: {
      total: metrics.requestsTotal,
      ok: metrics.requestsOk,
      error: metrics.requestsError,
      statusCounts: metrics.statusCounts,
      latencyMs: {
        p50: Number(percentile(metrics.latencyMs, 50).toFixed(3)),
        p95: Number(percentile(metrics.latencyMs, 95).toFixed(3)),
        p99: Number(percentile(metrics.latencyMs, 99).toFixed(3)),
      },
      successRate: Number(successRate.toFixed(3)),
    },
    eventMetrics: {
      attempted: metrics.attemptedEvents,
      accepted: metrics.acceptedEvents,
      effectiveEventsPerMin: Number(achievedEventsPerMin.toFixed(3)),
      acceptedEventsPerMin: Number(acceptedEventsPerMin.toFixed(3)),
      targetEventsPerMin: config.eventsPerMin,
    },
    queueMetrics: {
      peakLag,
      trailingLag: Number(trailingLag.toFixed(3)),
      lagRecoverThreshold: Number(lagRecoverThreshold.toFixed(3)),
      maxDlq,
    },
    healthMetrics: {
      apiMaxConsecutiveFails: metrics.maxConsecutiveApiHealthFails,
      workerMaxConsecutiveFails: metrics.maxConsecutiveWorkerHealthFails,
    },
    slo,
    overallPass,
    errors: metrics.errorSamples,
    samples,
    recommendations:
      overallPass
        ? []
        : [
            'If lag stays high, run at least 2 workers: docker compose up --build --scale worker=2',
            'Inspect worker logs for retry/DLQ growth before raising ingest rate further.',
          ],
  };

  fs.writeFileSync(config.reportFile, JSON.stringify(report, null, 2));

  console.log('\n=== Ingest Benchmark Summary ===');
  console.log(`Duration: ${report.durationSec}s`);
  console.log(`Requests: total=${report.requestMetrics.total} ok=${report.requestMetrics.ok} err=${report.requestMetrics.error}`);
  console.log(
    `Latency ms: p50=${report.requestMetrics.latencyMs.p50} p95=${report.requestMetrics.latencyMs.p95} p99=${report.requestMetrics.latencyMs.p99}`,
  );
  console.log(
    `Events/min: attempted=${report.eventMetrics.effectiveEventsPerMin.toFixed(2)} accepted=${report.eventMetrics.acceptedEventsPerMin.toFixed(2)} target=${report.eventMetrics.targetEventsPerMin}`,
  );
  console.log(
    `Queue: peakLag=${report.queueMetrics.peakLag} trailingLag=${report.queueMetrics.trailingLag} maxDlq=${report.queueMetrics.maxDlq}`,
  );
  console.log(`Report: ${config.reportFile}`);

  const mark = (pass) => (pass ? 'PASS' : 'FAIL');
  console.log(`SLO ingest success >= ${config.successRateThreshold}%: ${mark(slo.ingestSuccessRate.pass)} (${slo.ingestSuccessRate.value}%)`);
  console.log(`SLO lag recovered near end: ${mark(slo.lagRecoveredNearEnd.pass)} (tail=${slo.lagRecoveredNearEnd.value}, threshold=${slo.lagRecoveredNearEnd.threshold})`);
  console.log(`SLO dlq == 0: ${mark(slo.dlqZero.pass)} (dlq=${slo.dlqZero.value})`);
  console.log(
    `SLO health stable (<${config.healthFailThreshold} consecutive fails): ${mark(slo.healthStable.pass)} (api=${report.healthMetrics.apiMaxConsecutiveFails}, worker=${report.healthMetrics.workerMaxConsecutiveFails})`,
  );
  console.log(`OVERALL: ${overallPass ? 'PASS' : 'FAIL'}`);
  if (!overallPass) {
    report.recommendations.forEach((line) => console.log(`- ${line}`));
  }

  if (redis.isOpen) {
    await redis.quit().catch(() => null);
  }

  process.exit(overallPass ? 0 : 1);
}

main().catch(async (error) => {
  console.error(`benchmark failed: ${String(error)}`);
  process.exit(1);
});

#!/usr/bin/env node
/**
 * Event Simulator
 * Generates ~100-200 events/second to simulate real storefront traffic.
 *
 * Usage:
 *   node scripts/simulate-events.js [--store store_alpha] [--rate 150] [--duration 60]
 *
 * Design notes:
 * - Realistic funnel: page_view >> add_to_cart >> checkout_started >> purchase
 * - Sends events in micro-batches (every 500ms) to reduce HTTP overhead
 * - Uses a fixed product catalog to generate meaningful top-products data
 * - Generates data spread across last 30 days for historical charts
 */

const http = require('http');
const { randomUUID } = require('crypto');

// Parse CLI args
const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : def;
};

const STORE_ID   = getArg('--store', 'store_alpha');
const RATE       = parseInt(getArg('--rate', '150'));   // events/sec
const DURATION   = parseInt(getArg('--duration', '60')); // seconds
const API_URL    = getArg('--url', 'http://localhost:4000');
const SEED_DAYS  = getArg('--seed-days', '0');          // 0 = live mode

// Product catalog — fixed IDs so top-products chart is meaningful
const PRODUCTS = [
  { id: 'prod_sneakers_pro',    name: 'Pro Sneakers X1',    price: 129.99 },
  { id: 'prod_wireless_buds',   name: 'Wireless Earbuds V2', price: 79.99 },
  { id: 'prod_yoga_mat',        name: 'Premium Yoga Mat',    price: 49.99 },
  { id: 'prod_protein_shake',   name: 'Whey Protein 5lb',    price: 59.99 },
  { id: 'prod_laptop_stand',    name: 'Aluminium Lap Stand',  price: 39.99 },
  { id: 'prod_water_bottle',    name: 'Insulated Bottle',     price: 34.99 },
  { id: 'prod_resistance_band', name: 'Resistance Band Set',  price: 24.99 },
  { id: 'prod_foam_roller',     name: 'Deep Tissue Roller',   price: 29.99 },
  { id: 'prod_running_shorts',  name: 'Performance Shorts',   price: 44.99 },
  { id: 'prod_smart_watch',     name: 'FitTrack Watch',       price: 199.99 },
];

// Funnel probabilities (realistic eCommerce conversion funnel)
const EVENT_WEIGHTS = [
  { type: 'page_view',         weight: 55 },
  { type: 'add_to_cart',       weight: 25 },
  { type: 'remove_from_cart',  weight: 8  },
  { type: 'checkout_started',  weight: 7  },
  { type: 'purchase',          weight: 5  },
];

const TOTAL_WEIGHT = EVENT_WEIGHTS.reduce((s, e) => s + e.weight, 0);

function pickEventType() {
  let r = Math.random() * TOTAL_WEIGHT;
  for (const e of EVENT_WEIGHTS) {
    r -= e.weight;
    if (r <= 0) return e.type;
  }
  return 'page_view';
}

function pickProduct() {
  return PRODUCTS[Math.floor(Math.random() * PRODUCTS.length)];
}

function generateEvent(overrideTimestamp) {
  const type    = pickEventType();
  const product = pickProduct();
  const isPurchase = type === 'purchase' || type === 'add_to_cart' || type === 'remove_from_cart';

  const event = {
    event_id:   randomUUID(),
    store_id:   STORE_ID,
    event_type: type,
    data: {},
  };

  if (isPurchase) {
    event.data.product_id = product.id;
    if (type === 'purchase') {
      event.data.amount   = product.price;
      event.data.currency = 'USD';
    }
  }

  if (overrideTimestamp) {
    event.timestamp = overrideTimestamp;
  }

  return event;
}

function randomTimestampForDay(dayDate) {
  const start = new Date(dayDate);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(dayDate);
  end.setUTCHours(23, 59, 59, 999);
  const offset = Math.floor(Math.random() * (end.getTime() - start.getTime() + 1));
  return new Date(start.getTime() + offset).toISOString();
}

function httpPost(path, body) {
  return new Promise((resolve, reject) => {
    const data   = JSON.stringify(body);
    const url    = new URL(path, API_URL);
    const options = {
      hostname: url.hostname,
      port:     url.port || 80,
      path:     url.pathname,
      method:   'POST',
      headers: {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(data),
      },
    };

    const req = http.request(options, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => resolve({ status: res.statusCode, body: raw }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// ---------------------------------------------------------------
// Historical seed mode: backfill 30 days of data before going live
// ---------------------------------------------------------------
async function seedHistoricalData(days) {
  console.log(`🌱 Seeding ${days} days of historical data...`);
  const EVENTS_PER_DAY = 1_200;
  const CHUNK_SIZE = 500;

  for (let d = days; d >= 1; d--) {
    const batchDate = new Date();
    batchDate.setDate(batchDate.getDate() - d);
    const dateStr = batchDate.toISOString().slice(0, 10);

    const events = [];
    for (let i = 0; i < EVENTS_PER_DAY; i++) {
      const timestamp = randomTimestampForDay(batchDate);
      events.push(generateEvent(timestamp));
    }

    try {
      let sent = 0;
      for (let start = 0; start < events.length; start += CHUNK_SIZE) {
        const chunk = events.slice(start, start + CHUNK_SIZE);
        await httpPost('/api/v1/events/batch', { events: chunk });
        sent += chunk.length;
      }

      process.stdout.write(`  Day -${d} (${dateStr}): sent ${sent} events\n`);
    } catch (err) {
      console.error(`  Failed day -${d}:`, err.message);
    }
  }
  console.log('✅ Historical seed complete.\n');
}

// ---------------------------------------------------------------
// Live simulation loop
// ---------------------------------------------------------------
async function runSimulation() {
  const seedDays = parseInt(SEED_DAYS);
  if (seedDays > 0) {
    await seedHistoricalData(seedDays);
  }

  console.log(`🚀 Simulating ${RATE} events/sec for ${DURATION}s → ${STORE_ID}`);
  console.log(`   API: ${API_URL}\n`);

  const INTERVAL_MS   = 500; // fire every 500ms
  const EVENTS_PER_TICK = Math.round((RATE * INTERVAL_MS) / 1000);

  let totalSent = 0;
  let errors    = 0;
  const startTime = Date.now();

  const ticker = setInterval(async () => {
    const elapsed = (Date.now() - startTime) / 1000;
    if (elapsed >= DURATION) {
      clearInterval(ticker);
      console.log(`\n✅ Done. Sent ${totalSent} events (${errors} errors) in ${elapsed.toFixed(1)}s`);
      console.log(`   Effective rate: ${(totalSent / elapsed).toFixed(0)} events/sec`);
      return;
    }

    const batch = Array.from({ length: EVENTS_PER_TICK }, generateEvent);

    try {
      await httpPost('/api/v1/events/batch', { events: batch });
      totalSent += batch.length;
      process.stdout.write(
        `\r📦 Sent: ${totalSent} | Rate: ~${EVENTS_PER_TICK * 2}/s | Errors: ${errors}`,
      );
    } catch (err) {
      errors++;
    }
  }, INTERVAL_MS);
}

runSimulation().catch(console.error);

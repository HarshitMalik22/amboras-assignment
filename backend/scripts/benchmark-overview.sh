#!/usr/bin/env bash
set -euo pipefail

API_BASE="${API_BASE:-http://localhost:4000}"
STORE_ID="${1:-store_alpha}"
OUTPUT_MODE="${OUTPUT_MODE:-summary}"

echo "Creating demo token for store: ${STORE_ID}"
LOGIN_JSON="$(curl -sS -X POST "${API_BASE}/api/v1/auth/demo-login" \
  -H 'Content-Type: application/json' \
  -d "{\"store_id\":\"${STORE_ID}\"}")"

TOKEN="$(echo "$LOGIN_JSON" | node -e "const fs=require('fs');const data=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(data.token||'')")"

if [[ -z "$TOKEN" ]]; then
  echo "Failed to obtain token. Response:"
  echo "$LOGIN_JSON"
  exit 1
fi

echo "Running autocannon against /api/v1/analytics/overview"
if [[ "$OUTPUT_MODE" == "json" ]]; then
  npx autocannon -c 50 -d 20 -j -H "Authorization: Bearer ${TOKEN}" \
    "${API_BASE}/api/v1/analytics/overview?from=2026-03-01&to=2026-03-28"
  exit 0
fi

AUTOCANNON_JSON="$(npx autocannon -c 50 -d 20 -j -H "Authorization: Bearer ${TOKEN}" \
  "${API_BASE}/api/v1/analytics/overview?from=2026-03-01&to=2026-03-28")"

echo "$AUTOCANNON_JSON" | node -e "
const fs = require('fs');
const raw = fs.readFileSync(0, 'utf8');
const data = JSON.parse(raw);
const summary = {
  requests: {
    averagePerSec: data.requests?.average ?? null,
    total: data.requests?.total ?? null
  },
  latencyMs: {
    p50: data.latency?.p50 ?? null,
    p95: data.latency?.p95 ?? data.latency?.p97_5 ?? null,
    p99: data.latency?.p99 ?? null
  },
  throughput: {
    avgBytesPerSec: data.throughput?.average ?? null
  }
};
console.log(JSON.stringify(summary, null, 2));
"

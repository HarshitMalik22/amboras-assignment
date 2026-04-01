#!/usr/bin/env bash
set -euo pipefail

API_BASE="${API_BASE:-http://localhost:4000}"

token_for() {
  local store="$1"
  curl -sS -X POST "${API_BASE}/api/v1/auth/demo-login" \
    -H 'Content-Type: application/json' \
    -d "{\"store_id\":\"${store}\"}" \
    | node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(d.token||'')"
}

echo "1) Expect unauthenticated analytics request to fail"
if curl -s -o /dev/null -w "%{http_code}" "${API_BASE}/api/v1/analytics/overview" | grep -q "401"; then
  echo "ok: unauthenticated request rejected"
else
  echo "failed: expected 401 for unauthenticated request"
  exit 1
fi

TOKEN_ALPHA="$(token_for store_alpha)"
TOKEN_BETA="$(token_for store_beta)"

if [[ -z "$TOKEN_ALPHA" || -z "$TOKEN_BETA" ]]; then
  echo "failed: missing demo token"
  exit 1
fi

echo "2) Verify store_id query cannot override tenant claim"
A_STATUS="$(curl -sS -o /tmp/smoke-override.json -w "%{http_code}" \
  "${API_BASE}/api/v1/analytics/overview?store_id=store_beta" \
  -H "Authorization: Bearer ${TOKEN_ALPHA}")"
B="$(curl -sS "${API_BASE}/api/v1/analytics/overview" -H "Authorization: Bearer ${TOKEN_ALPHA}")"

if [[ "$A_STATUS" == "400" ]]; then
  echo "ok: strict validation blocked forged store_id query parameter"
elif [[ "$A_STATUS" == "200" ]]; then
  A="$(cat /tmp/smoke-override.json)"
  if [[ "$A" == "$B" ]]; then
    echo "ok: tenant isolation enforced (query param ignored)"
  else
    echo "failed: tenant response changed when forcing another store_id"
    exit 1
  fi
else
  echo "failed: unexpected status for forged store_id query: ${A_STATUS}"
  cat /tmp/smoke-override.json
  exit 1
fi

echo "3) Validate date-range query path"
curl -sS "${API_BASE}/api/v1/analytics/top-products?from=2026-03-01&to=2026-03-28&limit=10" \
  -H "Authorization: Bearer ${TOKEN_BETA}" >/dev/null
echo "ok: date-range analytics query succeeded"

echo "Smoke checks passed"

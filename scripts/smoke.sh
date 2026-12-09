#!/usr/bin/env bash
# Humo post-despliegue: levanta la app (o usa BASE_URL) y verifica /health, /ready, catálogo y DAST-lite.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${PORT:-3999}"; BASE="${BASE_URL:-http://127.0.0.1:$PORT}"
if [ -z "${BASE_URL:-}" ]; then
  DB_FILE=":memory:" PORT="$PORT" JWT_SECRET="ci-secret-ci-secret" WEBHOOK_SECRET="ci-webhook" node src/server.js >/tmp/skillio-smoke.log 2>&1 &
  PID=$!; trap 'kill $PID 2>/dev/null || true' EXIT
fi
for i in $(seq 1 30); do curl -fs "$BASE/health" >/dev/null 2>&1 && break; sleep 0.5; done
curl -fs "$BASE/health" | grep -q ok && echo "smoke: /health OK"
curl -fs "$BASE/ready"  | grep -q ready && echo "smoke: /ready OK"
curl -fs "$BASE/api/courses" >/dev/null && echo "smoke: /api/courses OK"
node scripts/dast-lite.mjs "$BASE"

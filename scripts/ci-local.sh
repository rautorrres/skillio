#!/usr/bin/env bash
# Pipeline CI local: mismas etapas que .github/workflows/ci.yml (equivalente reproducible sin runner de GitHub).
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p ci-evidence; LOG=ci-evidence/ci-local.log; : > "$LOG"
fail=0; stage() { local n="$1"; shift; local t0=$(date +%s.%N); echo "▶ $n" | tee -a "$LOG"
  if "$@" >>"$LOG" 2>&1; then printf "  ✔ %s (%.1f s)\n" "$n" "$(echo "$(date +%s.%N)-$t0" | bc)" | tee -a "$LOG"; else printf "  ✘ %s\n" "$n" | tee -a "$LOG"; fail=1; fi; }
echo "CI local · $(date -Iseconds) · node $(node -v) · commit $(git rev-parse --short HEAD 2>/dev/null)" | tee -a "$LOG"
stage "1 Instalación reproducible (npm ci)"  npm ci
stage "2 Lint + SAST (eslint-plugin-security)" npm run lint
stage "3 Auditoría de dependencias (npm audit, prod, high+)" npm run audit:prod
stage "3b Contrato OpenAPI válido" npm run docs:validate
stage "4 Pruebas automatizadas (31)" npm test
stage "5 Humo + DAST-lite sobre instancia levantada" bash scripts/smoke.sh
[ "$fail" = 0 ] && echo "RESULTADO: PIPELINE OK" | tee -a "$LOG" || echo "RESULTADO: PIPELINE FALLÓ" | tee -a "$LOG"
exit $fail

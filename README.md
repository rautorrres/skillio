# Skillio · Backend (v0.4.1)

API REST de **Skillio**, plataforma de microcursos y mentorías por suscripción (plan gratuito, mensual $9.990 y anual $95.900 CLP).
Proyecto académico UNIACC · Comercio Electrónico y Web Engineering · Unidad IV. Autor: Raúl Torres.

## Requisitos
Node.js ≥ 22.5 (usa `node:sqlite`). Opcional: Docker.

## Inicio rápido
```bash
npm ci
JWT_SECRET="cambia-esto-32-caracteres-min" WEBHOOK_SECRET="otro-secreto" npm start   # http://localhost:3000
npm test        # 31 pruebas automatizadas
npm run ci      # pipeline local completo (lint, auditoría, OpenAPI, pruebas, humo + DAST-lite)
npm run bench   # benchmark de carga (autocannon) -> bench/results-<BENCH_LABEL>.json
```

## Variables de entorno
| Variable | Descripción | Por defecto |
|---|---|---|
| `JWT_SECRET` | Secreto de firma JWT (obligatorio) | — |
| `WEBHOOK_SECRET` | Secreto HMAC del webhook de pagos (obligatorio) | — |
| `PORT` | Puerto HTTP | 3000 |
| `DB_FILE` | Archivo SQLite (`:memory:` para pruebas) | `skillio.db` |
| `TRUST_PROXY` | Saltos de proxy confiables (para la IP real tras un balanceador) | — |

## Documentación
- API: `docs/openapi.yaml` (OpenAPI 3.0.3, validado en el pipeline).
- Arquitectura: `docs/ARCHITECTURE.md` · Operación: `docs/RUNBOOK.md` · Procesos ágiles: `docs/SPRINTS.md` · Cambios: `CHANGELOG.md`.

## Calidad y seguridad
Lint con `eslint-plugin-security` (SAST), `npm audit`, DAST-lite (`scripts/dast-lite.mjs`, 14 controles) y OWASP ZAP baseline en GitHub Actions (`.github/workflows/ci.yml`).

## Límites declarados
Pasarela de pago **simulada**; no hay frontend (no aplica Lighthouse); los datos de negocio de los informes son simulados.

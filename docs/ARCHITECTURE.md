# Arquitectura · Skillio backend

## Visión general
Monolito modular Node.js (Express 4) con SQLite embebido (`node:sqlite`). Se eligió por simplicidad operativa en un prototipo; los límites entre módulos permiten extraer servicios después.

```
Cliente ──HTTP──▶ [helmet · X-Request-Id · log JSON · límite global]
                    ├─ /api/auth/*      (bcrypt async · JWT HS256 15 min · límite de login)
                    ├─ /api/courses     (caché TTL ─▶ SQL dinámico ─▶ índice / FTS5)
                    ├─ /api/orders/*    (monto desde BD · pasarela simulada)
                    ├─ /api/webhooks/*  (raw body · HMAC-SHA256 · anti-replay · idempotencia)
                    └─ /api/admin/*     (rol admin · métricas · cobros recurrentes)
                                   │
                                SQLite (users, courses+FTS5, plans, orders, subscriptions, webhook_events, audit_log)
```

## Decisiones (ADR resumidos)
| # | Decisión | Motivo | Consecuencia |
|---|---|---|---|
| 1 | SQLite + `node:sqlite` | Cero infraestructura para el prototipo | Un solo escritor; migrar a PostgreSQL para escalar horizontalmente |
| 2 | `bcrypt` nativo asíncrono | `bcryptjs` asíncrono seguía bloqueando el bucle (prueba T31: 4 ticks) | Requiere compilación/binario nativo (en Dockerfile) |
| 3 | Caché en memoria con TTL 30 s | Equivalente local de Redis; reduce lecturas repetidas | No se comparte entre instancias; con varias réplicas usar Redis |
| 4 | FTS5 *trigram* para `q` | Búsqueda por subcadena sin recorrer la tabla | Índice extra mantenido por *triggers* |
| 5 | Forzar plan con `+published` | El planificador elegía el índice compuesto con FTS | Acoplamiento a un detalle del optimizador; cubierto por benchmark |
| 6 | Webhook con HMAC + ventana 300 s + idempotencia | Evitar falsificación y reproducción | Requiere reloj sincronizado |
| 7 | CI/CD en GitHub Actions con promoción manual a producción | Control de cambios y *rollback* simple | Requiere entornos con revisores |

## Seguridad (mapa OWASP Top 10 2021)
A01 control de acceso por objeto (`/api/orders/:id`) y por rol · A02 secretos por entorno, JWT con algoritmo fijado · A03 consultas parametrizadas y escape de comodines · A04 límites de tasa y tamaño · A05 `helmet`, sin `X-Powered-By` · A06 `npm audit` en CI · A07 bloqueo de fuerza bruta en login · A08 firma del webhook · A09 registro de auditoría y accesos · A10 no hay llamadas salientes controladas por el usuario.

## Calidad y observabilidad
Registro JSON por solicitud con `requestId`; `/health` y `/ready` para balanceador; cierre ordenado por SIGTERM; métricas de negocio en `/api/admin/metrics`.

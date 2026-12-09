# Changelog
Formato basado en *Keep a Changelog*; versionado semántico.

## [0.4.1] · 2026-11-28
### Rendimiento
- Consulta del catálogo con SQL dinámico: solo incluye los filtros presentes, de modo que SQLite usa el índice `(published, area, level)`.
- Búsqueda de texto con FTS5 (tokenizador *trigram*); se fuerza el plan que parte desde FTS (`+published`), porque el planificador elegía el índice compuesto y recorría la tabla.
- Benchmark con consultas variadas (antes repetía una sola URL, lo que favorecía la caché del cliente).

## [0.4.0] · 2026-11-27
### Añadido
- Paginación (`page`, `limit` ≤ 50), `X-Total-Count`, `Cache-Control`, caché cache-aside en memoria con invalidación.
- Índices SQL (`courses`, `orders`, `subscriptions`); hash de contraseñas asíncrono con `bcrypt` nativo (el hash puro-JS bloqueaba el bucle de eventos).
- `/health`, `/ready`, `X-Request-Id`, registro JSON de accesos, cierre ordenado (SIGTERM), límite global por IP, respuesta 413.
- Métricas de negocio: embudo pedido→pagado, MRR, ARPU.
- Pruebas T22–T31, ESLint + SAST, DAST-lite, Dockerfile, workflow de GitHub Actions, OpenAPI.

## [0.3.0] · Unidad III
Backend base: autenticación JWT, roles, catálogo, pedidos, pasarela simulada, webhook firmado, cobros recurrentes con reintentos.

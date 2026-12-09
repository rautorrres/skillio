# Gestión ágil · Skillio Unidad IV (Scrum, 3 sprints; fechas por completar por el equipo)

**Objetivo del producto:** que el backend de la Unidad III sea seguro, rápido y desplegable con evidencia medible.
**Definición de Hecho (DoD):** código con pruebas pasando · lint/SAST sin errores · `npm audit` sin vulnerabilidades altas · documentación actualizada · cambio registrado en CHANGELOG · medición antes/después cuando afecta rendimiento.

## Tablero
| Sprint | Meta | Historias (puntos) | Resultado |
|---|---|---|---|
| 1 | Rendimiento base | Línea base de carga (3) · Paginación y cabeceras (3) · Índices SQL (2) · bcrypt asíncrono (3) | Completado; la paginación sola no mejoró la latencia |
| 2 | Observabilidad y robustez | `/health`/`/ready`/requestId/log JSON (3) · Cierre ordenado (2) · Límite global y 413 (3) · Métricas de negocio (3) | Completado |
| 3 | Calidad, CI/CD y documentación | SQL dinámico + FTS5 + caché (5) · ESLint/SAST + DAST-lite (3) · Workflow Actions + Docker (5) · OpenAPI/README/RUNBOOK (3) | Completado salvo ejecución real en GitHub (pendiente) |

## Retrospectiva
- **Bien:** medir antes de optimizar reveló que una "mejora" (paginación + `COUNT`) empeoró la búsqueda (p50 88 → 398 ms).
- **Mal:** el benchmark inicial repetía una URL; subestimaba la variabilidad real. Se corrigió con consultas aleatorias.
- **Aprendido:** el planificador de SQLite eligió un índice compuesto que anuló el FTS; se verificó con `EXPLAIN QUERY PLAN`.
- **Acciones:** correr el benchmark en cada cambio de consulta; ejecutar el pipeline en un repositorio real de GitHub y adjuntar captura.

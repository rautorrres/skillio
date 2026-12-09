# Runbook · Skillio backend

## Despliegue
1. Merge a `main` → el workflow corre lint/SAST, auditoría, pruebas, humo + DAST-lite, ZAP y construye la imagen `ghcr.io/<repo>/skillio:<sha>`.
2. Se despliega automáticamente a **staging** en Render: el job llama al *deploy hook* del servicio con `imgURL` = imagen del SHA, y luego ejecuta `scripts/smoke.sh` contra `STAGING_URL`.
3. Promoción a **producción**: `Run workflow` con `promote=true` (y `image_sha` opcional); requiere aprobación del entorno `production`.

### Configuración única (Render + GitHub)
- Render: servicio *Web Service* de tipo **Existing Image** (`ghcr.io/<usuario-en-minúsculas>/<repo>/skillio`), variables `JWT_SECRET`, `WEBHOOK_SECRET`, `DB_FILE=/data/skillio.db` y disco en `/data`. Si el paquete de GHCR es privado, agregar credenciales del registro.
- GitHub → Settings → Environments: `staging` y `production`, cada uno con el secreto `RENDER_DEPLOY_HOOK_URL` (Settings → Deploy Hook del servicio) y la variable `STAGING_URL` / `PRODUCTION_URL`. `production` con revisores requeridos.

## Verificación posterior
`curl $BASE/health` → `{"status":"ok"}` · `curl $BASE/ready` → `{"status":"ready"}` · `bash scripts/smoke.sh` (con `BASE_URL`).

## Rollback
Re-ejecutar el workflow con `promote=true` y `image_sha` = SHA de la última versión sana (las imágenes quedan etiquetadas por SHA y Render redespliega esa etiqueta). Los esquemas SQL son aditivos (`IF NOT EXISTS`), por lo que volver atrás no requiere revertir datos.

## Incidentes frecuentes
| Síntoma | Causa probable | Acción |
|---|---|---|
| 429 masivos | Límite global por IP tras un proxy | Fijar `TRUST_PROXY` con el número de saltos correcto |
| `/ready` = 503 | Base de datos inaccesible o volumen sin permisos | Revisar `DB_FILE` y permisos de `/data` |
| Latencia alta en login | Coste de bcrypt (12) bajo carga | Escalar CPU o limitar tasa de login |
| Catálogo desactualizado | Caché 30 s | Se invalida al crear cursos; esperar TTL |
| Webhooks rechazados | Reloj desfasado > 300 s o secreto distinto | Sincronizar NTP; revisar `WEBHOOK_SECRET` |

## Contactos y escalamiento
Responsable: Raúl Torres (prototipo académico).

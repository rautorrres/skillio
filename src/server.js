import { createApp } from './app.js';
const { app, db } = createApp({
  dbFile: process.env.DB_FILE || 'skillio.db',
  jwtSecret: process.env.JWT_SECRET,       // secretos desde el entorno / gestor de claves
  webhookSecret: process.env.WEBHOOK_SECRET
});
const port = Number(process.env.PORT || 3000);
const server = app.listen(port, () => console.log(JSON.stringify({ msg: 'Skillio API escuchando', port })));
// v0.4 · apagado ordenado: el orquestador envía SIGTERM al reemplazar la versión; se terminan las solicitudes en curso.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  server.close(() => { try { db.close(); } catch { /* ya cerrada */ } process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
});

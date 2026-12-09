// Simulación DETERMINISTA de una cohorte de negocio sobre la API real (datos ficticios, semilla fija).
// Parámetros declarados en el informe; los resultados salen de /api/admin/metrics, no de cálculos aparte.
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import { createApp } from '../src/app.js';

let seed = 20261128; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const P = { visitantesRegistrados: 600, pInicia: 0.22, pMensual: 0.70, pAprobado: 0.88, pFalloPersistente: 0.12, pFalloTransitorio: 0.10, ciclos: 3 };
const PWD = 'Clave-Segura-2026';
const ctx = createApp({ jwtSecret: 'sim-jwt', webhookSecret: 'sim-wh', bcryptCost: 4, loginLimit: 1e9, apiLimit: 1e9, log: () => {} });
const srv = ctx.app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
const j = (path, { method = 'GET', body, token } = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
ctx.db.prepare("INSERT INTO users(email,password_hash,role) VALUES ('admin@sim.test',?,'admin')").run(bcrypt.hashSync(PWD, 4));
const admin = (await j('/api/auth/login', { method: 'POST', body: { email: 'admin@sim.test', password: PWD } })).body.token;
const snap = async etiqueta => ({ etiqueta, ...(await j('/api/admin/metrics', { token: admin })).body });

const serie = [];
for (let i = 0; i < P.visitantesRegistrados; i++) {
  const email = `u${i}@sim.test`;
  await j('/api/auth/register', { method: 'POST', body: { email, password: PWD } });
  if (rnd() >= P.pInicia) continue;
  const token = (await j('/api/auth/login', { method: 'POST', body: { email, password: PWD } })).body.token;
  const planId = rnd() < P.pMensual ? 'monthly' : 'annual';
  const o = (await j('/api/orders', { method: 'POST', token, body: { planId } })).body;
  const tx = ctx.db.prepare('SELECT gateway_tx t FROM orders WHERE id=?').get(o.orderId).t;
  const wh = ctx.gateway.buildWebhook(tx, rnd() < P.pAprobado ? 'approved' : 'rejected');
  await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': wh.header }, body: wh.body });
}
serie.push(await snap('Mes 0 (alta)'));
for (let c = 1; c <= P.ciclos; c++) {
  for (const s of ctx.db.prepare("SELECT pay_token t FROM subscriptions WHERE status IN ('active','past_due')").all()) {
    if (ctx.failures.has(s.t)) continue;
    const x = rnd();
    if (x < P.pFalloPersistente / P.ciclos * 1.0) ctx.failures.set(s.t, 9);      // tarjeta inválida: agota reintentos y se suspende
    else if (x < (P.pFalloPersistente / P.ciclos) + P.pFalloTransitorio / P.ciclos) ctx.failures.set(s.t, 1); // fallo transitorio: se recupera
  }
  for (let r = 0; r < 3; r++) await j('/api/internal/renewals/run', { method: 'POST', token: admin, body: { daysAhead: 31 * c } });
  serie.push(await snap(`Mes ${c}`));
}
const out = { parametros: P, serie, semilla: 20261128, nota: 'Datos simulados; no representan usuarios reales.' };
fs.writeFileSync('bench/cohort.json', JSON.stringify(out, null, 2));
for (const s of serie) console.log(s.etiqueta.padEnd(14), 'estud', s.students, 'ped', s.orders, 'pag', s.paidOrders, 'orden→pago', s.orderToPaidPct + '%', 'conv', s.conversionPct + '%', 'churn', s.churnPct + '%', 'MRR', s.mrrClp, 'ARPU', s.arpuClp, 'activas', s.activeSubscriptions);
srv.close();

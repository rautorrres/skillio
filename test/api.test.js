import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import { createApp } from '../src/app.js';
import { signPayload } from '../src/gateway.js';

let srv, base, ctx;
const j = (path, { method = 'GET', body, token, headers = {} } = {}) =>
  fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body: body && JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null), headers: r.headers }));
const PWD = 'Clave-Segura-2026';
const login = async email => (await j('/api/auth/login', { method: 'POST', body: { email, password: PWD } })).body.token;

before(async () => {
  ctx = createApp({ jwtSecret: 'test-jwt-secret', webhookSecret: 'test-webhook-secret', bcryptCost: 4, loginLimit: 200, apiLimit: 100000 });
  const h = bcrypt.hashSync(PWD, 4);
  ctx.db.prepare("INSERT INTO users(email,password_hash,role) VALUES ('admin@skillio.test',?,'admin'),('mentor@skillio.test',?,'mentor')").run(h, h);
  srv = ctx.app.listen(0); base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => srv.close());

test('T01 registro crea siempre rol estudiante, aunque el cliente pida admin', async () => {
  const r = await j('/api/auth/register', { method: 'POST', body: { email: 'ana@mail.test', password: PWD, role: 'admin' } });
  assert.equal(r.status, 201); assert.equal(r.body.role, 'student');
});
test('T02 la contraseña se guarda con hash bcrypt (nunca en texto plano)', () => {
  const row = ctx.db.prepare("SELECT password_hash h FROM users WHERE email='ana@mail.test'").get();
  assert.match(row.h, /^\$2[aby]\$/); assert.notEqual(row.h, PWD);
});
test('T03 rechaza contraseñas cortas y correos inválidos', async () => {
  assert.equal((await j('/api/auth/register', { method: 'POST', body: { email: 'x@mail.test', password: 'corta' } })).status, 400);
  assert.equal((await j('/api/auth/register', { method: 'POST', body: { email: 'no-es-correo', password: PWD } })).status, 400);
});
test('T04 login devuelve JWT de 15 minutos; credenciales malas dan 401 genérico', async () => {
  const ok = await j('/api/auth/login', { method: 'POST', body: { email: 'ana@mail.test', password: PWD } });
  assert.equal(ok.status, 200); assert.equal(ok.body.expiresInSec, 900);
  const bad = await j('/api/auth/login', { method: 'POST', body: { email: 'ana@mail.test', password: 'otra-clave-123' } });
  assert.equal(bad.status, 401); assert.equal(bad.body.error, 'credenciales inválidas');
});
test('T05 RBAC: un estudiante no puede crear cursos; un mentor sí', async () => {
  const st = await login('ana@mail.test'), me = await login('mentor@skillio.test');
  const curso = { title: 'Marketing digital desde cero', area: 'marketing', level: 'basico' };
  assert.equal((await j('/api/courses', { method: 'POST', token: st, body: curso })).status, 403);
  assert.equal((await j('/api/courses', { method: 'POST', token: me, body: curso })).status, 201);
  await j('/api/courses', { method: 'POST', token: me, body: { title: 'Python para datos', area: 'datos', level: 'intermedio' } });
});
test('T06 catálogo con búsqueda y filtros (RF3)', async () => {
  assert.equal((await j('/api/courses')).body.length, 2);
  assert.equal((await j('/api/courses?area=datos')).body.length, 1);
  assert.equal((await j('/api/courses?q=Marketing')).body.length, 1);
});
test('T07 inyección SQL en el filtro no devuelve datos ni rompe la consulta', async () => {
  const r = await j("/api/courses?area=' OR '1'='1");
  assert.equal(r.status, 200); assert.equal(r.body.length, 0);
});
test('T08 endpoints protegidos exigen token válido', async () => {
  assert.equal((await j('/api/orders', { method: 'POST', body: { planId: 'monthly' } })).status, 401);
  assert.equal((await j('/api/me/subscription', { token: 'token.falso.aqui' })).status, 401);
});
let order, tokenAna;
test('T09 el pedido toma el monto de la base de datos, no del cliente', async () => {
  tokenAna = await login('ana@mail.test');
  const r = await j('/api/orders', { method: 'POST', token: tokenAna, body: { planId: 'monthly', amountClp: 1 } });
  assert.equal(r.status, 201); assert.equal(r.body.amountClp, 9990); order = r.body;
  assert.match(r.body.paymentUrl, /^https:\/\//);
});
test('T10 webhook con firma inválida es rechazado y el pedido sigue pendiente', async () => {
  const tx = ctx.db.prepare('SELECT gateway_tx t FROM orders WHERE id=?').get(order.orderId).t;
  const wh = ctx.gateway.buildWebhook(tx);
  const r = await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=' + Math.floor(Date.now() / 1000) + ',v1=' + 'ab'.repeat(32) }, body: wh.body });
  assert.equal(r.status, 400);
  assert.equal(ctx.db.prepare('SELECT status s FROM orders WHERE id=?').get(order.orderId).s, 'pending');
});
test('T11 webhook firmado con marca de tiempo antigua es rechazado (anti-replay)', async () => {
  const tx = ctx.db.prepare('SELECT gateway_tx t FROM orders WHERE id=?').get(order.orderId).t;
  const wh = ctx.gateway.buildWebhook(tx, 'approved', 'evt_viejo', Math.floor(Date.now() / 1000) - 3600);
  const r = await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': wh.header }, body: wh.body });
  assert.equal(r.status, 400);
});
test('T12 webhook válido activa la suscripción (pago de prueba exitoso)', async () => {
  const tx = ctx.db.prepare('SELECT gateway_tx t FROM orders WHERE id=?').get(order.orderId).t;
  const wh = ctx.gateway.buildWebhook(tx, 'approved', 'evt_ok_1');
  const r = await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': wh.header }, body: wh.body });
  assert.equal(r.status, 200);
  assert.equal((await j(`/api/orders/${order.orderId}`, { token: tokenAna })).body.status, 'paid');
  assert.equal((await j('/api/me/subscription', { token: tokenAna })).body.status, 'active');
  globalThis.__wh = wh;
});
test('T13 el mismo evento reenviado no duplica la suscripción (idempotencia)', async () => {
  const wh = globalThis.__wh;
  const r = await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': wh.header }, body: wh.body });
  assert.equal(r.status, 200);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM subscriptions').get().n, 1);
});
test('T14 webhook con monto distinto al del pedido es rechazado (409)', async () => {
  const o = await j('/api/orders', { method: 'POST', token: tokenAna, body: { planId: 'annual' } });
  const tx = ctx.db.prepare('SELECT gateway_tx t FROM orders WHERE id=?').get(o.body.orderId).t;
  const body = JSON.stringify({ id: 'evt_manipulado', type: 'payment.approved', data: { token: tx, orderId: o.body.orderId, amountClp: 100 } });
  const t = Math.floor(Date.now() / 1000);
  const r = await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${signPayload('test-webhook-secret', t, body)}` }, body });
  assert.equal(r.status, 409);
});
test('T15 control de acceso a objetos: otro usuario no puede ver el pedido ajeno', async () => {
  await j('/api/auth/register', { method: 'POST', body: { email: 'bruno@mail.test', password: PWD } });
  const tb = await login('bruno@mail.test');
  assert.equal((await j(`/api/orders/${order.orderId}`, { token: tb })).status, 404);
});
test('T16 reembolso: solo admin; cancela la suscripción', async () => {
  assert.equal((await j(`/api/orders/${order.orderId}/refund`, { method: 'POST', token: tokenAna })).status, 403);
  const ta = await login('admin@skillio.test');
  const r = await j(`/api/orders/${order.orderId}/refund`, { method: 'POST', token: ta });
  assert.equal(r.status, 200);
  assert.equal(ctx.db.prepare('SELECT status s FROM orders WHERE id=?').get(order.orderId).s, 'refunded');
  assert.equal((await j('/api/me/subscription', { token: tokenAna })).body.status, 'cancelled');
});
test('T17 cobro recurrente: tras 3 fallos seguidos la suscripción pasa a past_due y luego a suspended', async () => {
  const ta = await login('admin@skillio.test');
  await j('/api/auth/register', { method: 'POST', body: { email: 'carla@mail.test', password: PWD } });
  const tc = await login('carla@mail.test');
  const o = await j('/api/orders', { method: 'POST', token: tc, body: { planId: 'monthly' } });
  const tx = ctx.db.prepare('SELECT gateway_tx t FROM orders WHERE id=?').get(o.body.orderId).t;
  const wh = ctx.gateway.buildWebhook(tx, 'approved', 'evt_carla');
  await fetch(base + '/api/webhooks/payments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': wh.header }, body: wh.body });
  ctx.failures.set(tx, 3);
  const run = () => j('/api/internal/renewals/run', { method: 'POST', token: ta, body: { daysAhead: 31 } });
  const r1 = (await run()).body.find(x => x.result !== 'renovada'), r2 = (await run()).body.find(x => x.retries === 2), r3 = (await run()).body.find(x => x.retries === 3);
  assert.equal(r1.result, 'past_due'); assert.equal(r2.result, 'past_due'); assert.equal(r3.result, 'suspended');
});
test('T18 las cabeceras de seguridad (helmet) están activas y no se expone Express', async () => {
  const r = await j('/api/plans');
  assert.ok(r.headers.get('strict-transport-security')); assert.ok(r.headers.get('x-content-type-options') === 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
});
test('T19 límite de intentos de login frena la fuerza bruta (429 al sexto intento)', async () => {
  const c2 = createApp({ jwtSecret: 's', webhookSecret: 'w', bcryptCost: 4, loginLimit: 5 });
  const s2 = c2.app.listen(0); const b2 = `http://127.0.0.1:${s2.address().port}`;
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await fetch(b2 + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'ana@mail.test', password: 'mala-clave-' + i }) })).status);
  s2.close();
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429, 429]);
});
test('T20 JSON mal formado devuelve 400 sin filtrar detalles internos', async () => {
  const r = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":' });
  assert.equal(r.status, 400); assert.equal((await r.json()).error, 'JSON mal formado');
});
test('T21 medición de rendimiento: GET /api/courses, 300 solicitudes', async () => {
  const ts = [];
  for (let i = 0; i < 300; i++) { const t0 = performance.now(); await fetch(base + '/api/courses?area=datos').then(r => r.json()); ts.push(performance.now() - t0); }
  ts.sort((a, b) => a - b);
  const p = q => +ts[Math.floor(q * (ts.length - 1))].toFixed(2);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- ruta fija de salida de pruebas
  fs.writeFileSync(new URL('./perf.json', import.meta.url), JSON.stringify({ n: ts.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: +ts.at(-1).toFixed(2) }));
  assert.ok(p(0.95) < 200);
});

// ======================= v0.4 (Unidad IV): pruebas de las mejoras iterativas =======================
test('T22 paginación del catálogo: 20 por defecto, máximo 50 y total en cabecera', async () => {
  const tm = await login('mentor@skillio.test');
  for (let i = 0; i < 60; i++) await j('/api/courses', { method: 'POST', token: tm, body: { title: `Curso paginado ${i}`, area: 'pagina', level: 'basico' } });
  const a = await j('/api/courses?area=pagina');
  assert.equal(a.body.length, 20); assert.equal(a.headers.get('x-total-count'), '60');
  assert.equal((await j('/api/courses?area=pagina&limit=1000')).body.length, 50);
  const p2 = await j('/api/courses?area=pagina&page=2');
  assert.notEqual(p2.body[0].id, a.body[0].id);
  assert.equal((await j('/api/courses?area=pagina&page=-3&limit=abc')).body.length, 20);
});
test('T23 los comodines % y _ de la búsqueda se tratan como texto literal', async () => {
  const tm = await login('mentor@skillio.test');
  await j('/api/courses', { method: 'POST', token: tm, body: { title: 'Oferta 100% real', area: 'ofertas', level: 'basico' } });
  const r = await j('/api/courses?q=' + encodeURIComponent('%'));
  assert.ok(r.body.length >= 1 && r.body.every(c => c.title.includes('%')));
  assert.equal((await j('/api/courses?q=' + encodeURIComponent('_______________'))).body.length, 0);
});
test('T24 sondas /health y /ready responden para el despliegue', async () => {
  assert.equal((await j('/health')).body.status, 'ok');
  assert.equal((await j('/ready')).body.status, 'ready');
});
test('T25 X-Request-Id: se genera, se respeta si es válido y se descarta si es sospechoso', async () => {
  const a = await j('/api/plans'); assert.match(a.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  const b = await j('/api/plans', { headers: { 'X-Request-Id': 'trace-abc12345' } }); assert.equal(b.headers.get('x-request-id'), 'trace-abc12345');
  const c = await j('/api/plans', { headers: { 'X-Request-Id': 'x'.repeat(200) } }); assert.notEqual(c.headers.get('x-request-id'), 'x'.repeat(200));
});
test('T26 límite global de la API: la solicitud número 4 recibe 429', async () => {
  const c2 = createApp({ jwtSecret: 's', webhookSecret: 'w', bcryptCost: 4, apiLimit: 3 });
  const s2 = c2.app.listen(0); const b2 = `http://127.0.0.1:${s2.address().port}`;
  const codes = []; for (let i = 0; i < 5; i++) codes.push((await fetch(b2 + '/api/plans')).status);
  s2.close(); assert.deepEqual(codes, [200, 200, 200, 429, 429]);
});
test('T27 el catálogo declara caché pública de 60 s', async () => {
  assert.match((await j('/api/courses')).headers.get('cache-control'), /max-age=60/);
});
test('T28 JWT con algoritmo "none" o firmado con otra clave es rechazado', async () => {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 1, role: 'admin' })}.`;
  assert.equal((await j('/api/admin/metrics', { token: none })).status, 401);
  const jwt = (await import('jsonwebtoken')).default;
  const otra = jwt.sign({ sub: 1, role: 'admin' }, 'otra-clave', { algorithm: 'HS256' });
  assert.equal((await j('/api/admin/metrics', { token: otra })).status, 401);
});
test('T29 cuerpo mayor a 10 kB es rechazado (413) sin procesarlo', async () => {
  const r = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.cl', password: 'x'.repeat(20000) }) });
  assert.equal(r.status, 413);
});
test('T30 métricas de negocio: embudo pedido→pago, MRR y ARPU', async () => {
  const ta = await login('admin@skillio.test');
  const m = (await j('/api/admin/metrics', { token: ta })).body;
  const orders = ctx.db.prepare('SELECT COUNT(*) n FROM orders').get().n;
  const paid = ctx.db.prepare("SELECT COUNT(*) n FROM orders WHERE status IN ('paid','refunded')").get().n;
  assert.equal(m.orders, orders); assert.equal(m.paidOrders, paid);
  assert.equal(m.orderToPaidPct, +(100 * paid / orders).toFixed(1));
  const activos = ctx.db.prepare("SELECT p.price_clp*30.0/p.period_days v FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active'").all();
  assert.equal(m.mrrClp, Math.round(activos.reduce((a, x) => a + x.v, 0)));
});
test('T31 el login con bcrypt no bloquea el bucle de eventos (se siguen atendiendo temporizadores)', async () => {
  const c2 = createApp({ jwtSecret: 's', webhookSecret: 'w', bcryptCost: 10, loginLimit: 100, apiLimit: 1000 });
  const h = bcrypt.hashSync(PWD, 10); c2.db.prepare("INSERT INTO users(email,password_hash,role) VALUES ('u@x.test',?,'student')").run(h);
  const s2 = c2.app.listen(0); const b2 = `http://127.0.0.1:${s2.address().port}`;
  let ticks = 0; const iv = setInterval(() => ticks++, 2);
  await Promise.all([1, 2, 3].map(() => fetch(b2 + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'u@x.test', password: PWD }) })));
  clearInterval(iv); s2.close();
  assert.ok(ticks > 20, `ticks=${ticks}`);
});

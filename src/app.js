import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { openDb } from './db.js';
import { SimulatedGateway, verifySignature } from './gateway.js';

const MAX_RETRIES = 3;

export function createApp({ dbFile = ':memory:', jwtSecret, webhookSecret, bcryptCost = 12, loginLimit = 5, apiLimit = 300, catalogCacheMs = 30_000, log = process.env.NODE_ENV === 'test' ? () => {} : l => console.log(JSON.stringify(l)) } = {}) {
  if (!jwtSecret || !webhookSecret) throw new Error('Los secretos deben venir del entorno (gestor de claves), no del código.');
  const db = openDb(dbFile);
  const gateway = new SimulatedGateway(webhookSecret);
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY)); // detrás de balanceador/CDN: IP real para los límites
  app.use(helmet());

  // v0.4 · Observabilidad: identificador de correlación por solicitud y registro JSON (sin datos personales ni cuerpos).
  app.use((req, res, next) => {
    const id = /^[\w-]{8,64}$/.test(req.get('X-Request-Id') || '') ? req.get('X-Request-Id') : crypto.randomUUID();
    const t0 = process.hrtime.bigint();
    res.set('X-Request-Id', id);
    res.on('finish', () => log({ ts: new Date().toISOString(), id, method: req.method, path: req.path, status: res.statusCode, ms: Number(process.hrtime.bigint() - t0) / 1e6 }));
    next();
  });
  // v0.4 · Sondas para el despliegue: liveness (proceso vivo) y readiness (la base responde).
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/ready', (_req, res) => { try { db.prepare('SELECT 1').get(); res.json({ status: 'ready' }); } catch { res.status(503).json({ status: 'not ready' }); } });

  const audit = (actor, action, detail = '') => db.prepare('INSERT INTO audit_log(actor,action,detail) VALUES (?,?,?)').run(String(actor), action, detail);
  const now = () => new Date();
  const addDays = (d, n) => new Date(d.getTime() + n * 86400000).toISOString();

  // ---------- Webhook: cuerpo CRUDO para poder verificar la firma ----------
  app.post('/api/webhooks/payments', rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false }), express.raw({ type: 'application/json', limit: '10kb' }), (req, res) => {
    const raw = req.body.toString('utf8');
    const check = verifySignature(webhookSecret, req.get('Stripe-Signature') || req.get('X-Signature'), raw);
    if (!check.ok) { audit('webhook', 'rechazado', check.reason); return res.status(400).json({ error: check.reason }); }
    const event = JSON.parse(raw);
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND gateway_tx = ?').get(event.data.orderId, event.data.token);
    if (!order) return res.status(404).json({ error: 'pedido no encontrado' });
    if (event.data.amountClp !== order.amount_clp) { audit('webhook', 'monto_no_coincide', `order=${order.id}`); return res.status(409).json({ error: 'el monto no coincide con el pedido' }); }
    // Idempotencia: la pasarela reintenta; el mismo evento no puede activar dos veces.
    // Se registra solo tras validar, para que un evento rechazado pueda reintentarse.
    try { db.prepare('INSERT INTO webhook_events(event_id) VALUES (?)').run(event.id); }
    catch { return res.status(200).json({ status: 'duplicado ignorado' }); }
    if (event.type === 'payment.approved') {
      db.prepare("UPDATE orders SET status='paid' WHERE id=?").run(order.id);
      const plan = db.prepare('SELECT * FROM plans WHERE id=?').get(order.plan_id);
      db.prepare("INSERT INTO subscriptions(user_id,plan_id,status,renews_at,pay_token) VALUES (?,?,'active',?,?)").run(order.user_id, order.plan_id, addDays(now(), plan.period_days), order.gateway_tx);
      audit('webhook', 'pago_aprobado', `order=${order.id}`);
    } else {
      db.prepare("UPDATE orders SET status='failed' WHERE id=?").run(order.id);
      audit('webhook', 'pago_rechazado', `order=${order.id}`);
    }
    res.json({ status: 'procesado' });
  });

  app.use('/api', rateLimit({ windowMs: 60_000, limit: apiLimit, standardHeaders: true, legacyHeaders: false, message: { error: 'demasiadas solicitudes; intenta más tarde' } })); // v0.4 · límite global por IP
  app.use(express.json({ limit: '10kb' }));

  // ---------- Autenticación ----------
  const emailOk = e => typeof e === 'string' && /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(e);
  const sign = u => jwt.sign({ sub: u.id, role: u.role }, jwtSecret, { expiresIn: '15m', algorithm: 'HS256' });
  const auth = (req, res, next) => {
    const h = req.get('Authorization') || '';
    if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'token requerido' });
    try { req.user = jwt.verify(h.slice(7), jwtSecret, { algorithms: ['HS256'] }); next(); }
    catch { res.status(401).json({ error: 'token inválido o expirado' }); }
  };
  const requireRole = (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'permiso insuficiente para este rol' });

  app.post('/api/auth/register', async (req, res) => {
    const { email, password } = req.body || {};
    if (!emailOk(email)) return res.status(400).json({ error: 'correo inválido' });
    if (typeof password !== 'string' || password.length < 10) return res.status(400).json({ error: 'la contraseña debe tener al menos 10 caracteres' });
    try {
      const hash = await bcrypt.hash(password, bcryptCost); // v0.4 · asíncrono: no bloquea el bucle de eventos
      const r = db.prepare("INSERT INTO users(email,password_hash,role) VALUES (?,?, 'student')").run(email.toLowerCase(), hash); // el rol NO viene del cliente
      audit(r.lastInsertRowid, 'registro');
      res.status(201).json({ id: Number(r.lastInsertRowid), role: 'student' });
    } catch { res.status(409).json({ error: 'el correo ya está registrado' }); }
  });

  const loginLimiter = rateLimit({ windowMs: 60_000, limit: loginLimit, standardHeaders: true, legacyHeaders: false, message: { error: 'demasiados intentos; espera un minuto' } });
  app.post('/api/auth/login', loginLimiter, async (req, res) => {
    const { email, password } = req.body || {};
    const u = emailOk(email) ? db.prepare('SELECT * FROM users WHERE email=?').get(email.toLowerCase()) : null;
    if (!u || !(await bcrypt.compare(String(password || ''), u.password_hash))) { audit(email || '?', 'login_fallido'); return res.status(401).json({ error: 'credenciales inválidas' }); }
    audit(u.id, 'login_ok');
    res.json({ token: sign(u), expiresInSec: 900 });
  });

  // ---------- Catálogo (RF3) ----------
  // v0.4 · caché cache-aside en memoria para el catálogo (equivalente local de Redis): TTL corto y se vacía al crear cursos.
  const catalogCache = new Map();
  app.get('/api/courses', (req, res) => {
    const { area, level, q } = req.query;
    // Paginación acotada (por defecto 20, máximo 50) y total en cabecera.
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const key = JSON.stringify([area ?? null, level ?? null, q ?? null, limit, page]);
    const hit = catalogCacheMs > 0 ? catalogCache.get(key) : undefined;
    if (hit && hit.exp > Date.now()) return res.set('X-Total-Count', String(hit.total)).set('X-Cache', 'HIT').set('Cache-Control', 'public, max-age=60').json(hit.rows);
    // SQL dinámico solo con los filtros presentes: así SQLite puede usar el índice (area, level) y FTS5 para el texto.
    const conds = ['published=1'], args = [];
    if (typeof area === 'string') { conds.push('area=?'); args.push(area); }
    if (typeof level === 'string') { conds.push('level=?'); args.push(level); }
    if (typeof q === 'string' && q.length > 0) {
      const t = q.slice(0, 50);
      if (t.length >= 3) { conds.push('id IN (SELECT rowid FROM courses_fts WHERE courses_fts MATCH ?)'); args.push('"' + t.replace(/"/g, '""') + '"'); }
      else { conds.push("title LIKE ? ESCAPE '\\'"); args.push(`%${t.replace(/[\\%_]/g, '\\$&')}%`); }
    }
    // Con búsqueda de texto, `+published` impide que SQLite elija el índice (published,...) y recorra toda la tabla: el plan correcto parte desde FTS5.
    const where = (conds[0] = typeof q === 'string' && q.length >= 3 ? '+published=1' : conds[0], conds.join(' AND '));
    const total = db.prepare(`SELECT COUNT(*) n FROM courses WHERE ${where}`).get(...args).n;
    const rows = db.prepare(`SELECT id,title,area,level FROM courses WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit);
    if (catalogCacheMs > 0) { if (catalogCache.size >= 1000) catalogCache.clear(); catalogCache.set(key, { rows, total, exp: Date.now() + catalogCacheMs }); }
    res.set('X-Total-Count', String(total)).set('X-Cache', 'MISS').set('Cache-Control', 'public, max-age=60').json(rows);
  });
  app.post('/api/courses', auth, requireRole('mentor', 'admin'), (req, res) => {
    const { title, area, level } = req.body || {};
    if (![title, area].every(v => typeof v === 'string' && v.length > 2 && v.length < 120) || !['basico', 'intermedio', 'avanzado'].includes(level))
      return res.status(400).json({ error: 'datos del curso inválidos' });
    const r = db.prepare('INSERT INTO courses(title,area,level,mentor_id) VALUES (?,?,?,?)').run(title, area, level, req.user.sub);
    catalogCache.clear(); // invalidación: el catálogo cambió
    audit(req.user.sub, 'curso_creado', `id=${r.lastInsertRowid}`);
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });

  // ---------- Pedidos y pagos (RF4) ----------
  app.get('/api/plans', (_req, res) => res.json(db.prepare('SELECT * FROM plans').all()));
  app.post('/api/orders', auth, (req, res) => {
    const plan = db.prepare('SELECT * FROM plans WHERE id=?').get(String(req.body?.planId));
    if (!plan || plan.price_clp === 0) return res.status(400).json({ error: 'plan inválido o gratuito' });
    // El monto sale SIEMPRE de la base de datos, nunca del cliente.
    const o = db.prepare("INSERT INTO orders(user_id,plan_id,amount_clp,status) VALUES (?,?,?,'pending')").run(req.user.sub, plan.id, plan.price_clp);
    const tx = gateway.createTransaction({ orderId: Number(o.lastInsertRowid), amountClp: plan.price_clp });
    db.prepare('UPDATE orders SET gateway_tx=? WHERE id=?').run(tx.token, o.lastInsertRowid);
    audit(req.user.sub, 'pedido_creado', `order=${o.lastInsertRowid}`);
    res.status(201).json({ orderId: Number(o.lastInsertRowid), amountClp: plan.price_clp, paymentUrl: tx.paymentUrl });
  });
  app.get('/api/orders/:id', auth, (req, res) => {
    const o = db.prepare('SELECT id,user_id,plan_id,amount_clp,status FROM orders WHERE id=?').get(Number(req.params.id));
    // Control de acceso a nivel de objeto (OWASP A01): un usuario solo ve sus pedidos.
    if (!o || (o.user_id !== req.user.sub && req.user.role !== 'admin')) return res.status(404).json({ error: 'pedido no encontrado' });
    res.json(o);
  });
  app.get('/api/me/subscription', auth, (req, res) => res.json(db.prepare('SELECT plan_id,status,renews_at FROM subscriptions WHERE user_id=? ORDER BY id DESC LIMIT 1').get(req.user.sub) ?? { plan_id: 'free', status: 'active' }));

  app.post('/api/orders/:id/refund', auth, requireRole('admin'), (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(req.params.id));
    if (!o || o.status !== 'paid') return res.status(409).json({ error: 'solo se reembolsan pedidos pagados' });
    gateway.refund(o.gateway_tx);
    db.prepare("UPDATE orders SET status='refunded' WHERE id=?").run(o.id);
    db.prepare("UPDATE subscriptions SET status='cancelled' WHERE user_id=? AND pay_token=?").run(o.user_id, o.gateway_tx);
    audit(req.user.sub, 'reembolso', `order=${o.id}`);
    res.json({ refunded: true });
  });

  // ---------- Cobros recurrentes con reintentos (RF4) ----------
  const failures = new Map(); // solo para simular fallos de cobro en pruebas
  app.post('/api/internal/renewals/run', auth, requireRole('admin'), (req, res) => {
    const due = db.prepare("SELECT * FROM subscriptions WHERE status IN ('active','past_due') AND renews_at <= ?").all(addDays(now(), Number(req.body?.daysAhead ?? 0)));
    const out = [];
    for (const s of due) {
      const left = failures.get(s.pay_token) ?? 0;
      const r = gateway.chargeRecurring(s.pay_token, left);
      if (r.approved) { const plan = db.prepare('SELECT * FROM plans WHERE id=?').get(s.plan_id); db.prepare("UPDATE subscriptions SET status='active',retries=0,renews_at=? WHERE id=?").run(addDays(now(), plan.period_days), s.id); out.push({ id: s.id, result: 'renovada' }); }
      else {
        failures.set(s.pay_token, left - 1 > 0 ? left - 1 : 0);
        const retries = s.retries + 1;
        const status = retries >= MAX_RETRIES ? 'suspended' : 'past_due';
        db.prepare('UPDATE subscriptions SET status=?,retries=? WHERE id=?').run(status, retries, s.id);
        out.push({ id: s.id, result: status, retries });
      }
    }
    res.json(out);
  });

  // ---------- Métricas (RF8) ----------
  app.get('/api/admin/metrics', auth, requireRole('admin'), (_req, res) => {
    const c = q => db.prepare(q).get().n;
    const pct = (a, b) => (b ? +(100 * a / b).toFixed(1) : 0);
    const users = c("SELECT COUNT(*) n FROM users WHERE role='student'");
    const paying = c("SELECT COUNT(DISTINCT user_id) n FROM subscriptions WHERE status='active'");
    const cancelled = c("SELECT COUNT(*) n FROM subscriptions WHERE status IN ('cancelled','suspended')");
    const total = c('SELECT COUNT(*) n FROM subscriptions');
    // v0.4 · embudo y métricas de negocio: pedidos creados -> pagados, ingreso mensual recurrente (MRR) normalizado a 30 días.
    const orders = c('SELECT COUNT(*) n FROM orders');
    const paidOrders = c("SELECT COUNT(*) n FROM orders WHERE status IN ('paid','refunded')");
    const mrr = Math.round(db.prepare("SELECT COALESCE(SUM(p.price_clp * 30.0 / p.period_days),0) m FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active'").get().m);
    res.json({
      conversionPct: pct(paying, users), churnPct: pct(cancelled, total), activeSubscriptions: paying,
      students: users, orders, paidOrders, orderToPaidPct: pct(paidOrders, orders), mrrClp: mrr, arpuClp: paying ? Math.round(mrr / paying) : 0
    });
  });

  // ---------- Errores: sin filtrar detalles internos ----------
  app.use((err, _req, res, _next) => {
    // v0.4 · hallazgo del sprint 1: un cuerpo demasiado grande devolvía 500; corresponde 413. Los demás errores no filtran detalles.
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON mal formado' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'cuerpo demasiado grande' });
    res.status(500).json({ error: 'error interno' });
  });

  return { app, db, gateway, failures };
}

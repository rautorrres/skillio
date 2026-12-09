// Banco de pruebas de rendimiento (autocannon) sobre el backend, en memoria y en la misma máquina.
// Uso: BENCH_LABEL=v0.3.0 node bench/run.js  -> escribe bench/results-<label>.json
import autocannon from 'autocannon';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import { createApp } from '../src/app.js';

const LABEL = process.env.BENCH_LABEL || 'actual';
const N_COURSES = Number(process.env.N_COURSES || 20000);
const DURATION = Number(process.env.DURATION || 8);
const PWD = 'Clave-Segura-2026';

const ctx = createApp({ catalogCacheMs: process.env.CACHE_OFF ? 0 : 30000, jwtSecret: 'bench-jwt', webhookSecret: 'bench-wh', bcryptCost: 12, loginLimit: 1e9, ...(process.env.BENCH_LOG === 'on' ? {} : { log: () => {} }), ...(process.env.NO_GLOBAL_LIMIT ? {} : { apiLimit: 1e9 }) });
const hash = bcrypt.hashSync(PWD, 12);
ctx.db.prepare("INSERT INTO users(email,password_hash,role) VALUES ('mentor@bench.test',?,'mentor'),('alumno@bench.test',?,'student')").run(hash, hash);
const areas = ['programacion', 'datos', 'diseno', 'marketing', 'negocios', 'idiomas', 'finanzas', 'producto'];
const levels = ['basico', 'intermedio', 'avanzado'];
ctx.db.exec('BEGIN');
const ins = ctx.db.prepare('INSERT INTO courses(title,area,level,mentor_id) VALUES (?,?,?,1)');
for (let i = 0; i < N_COURSES; i++) ins.run(`Curso ${i} de ${areas[i % 8]}`, areas[i % 8], levels[i % 3]);
ctx.db.exec('COMMIT');

const srv = ctx.app.listen(0);
const base = `http://127.0.0.1:${srv.address().port}`;
const pick = r => ({ rps: Math.round(r.requests.average), p50: r.latency.p50, p97_5: r.latency.p97_5, p99: r.latency.p99, max: r.latency.max, errors: r.errors + r.non2xx, bytesPerSec: Math.round(r.throughput.average) });
const run = (o) => autocannon({ duration: DURATION, ...o });

const out = { label: LABEL, nCourses: N_COURSES, node: process.version, duration: DURATION, scenarios: {} };
// Cada solicitud usa una combinación distinta (como lo haría tráfico real), no la misma URL repetida.
const rnd = n => Math.floor(Math.random() * n);
const vary = mk => ({ requests: [{ setupRequest: req => { req.path = mk(); return req; } }] });
const filtro = () => `/api/courses?area=${areas[rnd(8)]}&level=${levels[rnd(3)]}&page=${1 + rnd(3)}`;
const busqueda = () => `/api/courses?q=${encodeURIComponent('Curso ' + rnd(N_COURSES))}`; // consultas casi siempre distintas (caché frío)
await run({ url: base + '/api/plans', connections: 10, duration: 2 });

out.scenarios.S1_catalogo_filtrado = pick(await run({ url: base, connections: 50, ...vary(filtro) }));
out.scenarios.S2_catalogo_busqueda = pick(await run({ url: base, connections: 50, ...vary(busqueda) }));
const [cat, log] = await Promise.all([
  run({ url: base, connections: 50, ...vary(filtro) }),
  run({ url: base + '/api/auth/login', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'alumno@bench.test', password: PWD }), connections: 4 })
]);
out.scenarios.S3_catalogo_bajo_logins = pick(cat);
out.scenarios.S3_logins = pick(log);

srv.close();
// ruta fija construida internamente, no proviene de entrada de usuario
// eslint-disable-next-line security/detect-non-literal-fs-filename
fs.writeFileSync(`bench/results-${LABEL}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
process.exit(0);

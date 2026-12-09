// DAST ligero (no reemplaza a OWASP ZAP): sondea una instancia en ejecución y verifica controles básicos.
// Uso: node scripts/dast-lite.mjs http://127.0.0.1:3000
const base = process.argv[2] ?? 'http://127.0.0.1:3000';
const res = [];
const check = (id, desc, ok, det = '') => res.push({ id, desc, ok, det });
const get = (p, o) => fetch(base + p, o);

let r = await get('/health');
const h = r.headers;
check('D01', 'Cabecera X-Content-Type-Options: nosniff', h.get('x-content-type-options') === 'nosniff');
check('D02', 'Cabecera Content-Security-Policy presente', !!h.get('content-security-policy'));
check('D03', 'No expone X-Powered-By', !h.get('x-powered-by'));
check('D04', 'Strict-Transport-Security presente', !!h.get('strict-transport-security'));
check('D05', 'Responde X-Request-Id', !!h.get('x-request-id'));

r = await get('/api/admin/metrics');
check('D06', 'Ruta admin sin token → 401', r.status === 401, `status ${r.status}`);
r = await get('/api/admin/metrics', { headers: { authorization: 'Bearer abc.def.ghi' } });
check('D07', 'Token basura → 401', r.status === 401, `status ${r.status}`);

const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":1,"role":"admin"}').toString('base64url')}.`;
r = await get('/api/admin/metrics', { headers: { authorization: 'Bearer ' + none } });
check('D08', 'JWT alg=none rechazado → 401', r.status === 401, `status ${r.status}`);

r = await get('/api/courses?q=' + encodeURIComponent("' OR 1=1 --"));
check('D09', 'Inyección SQL en q no rompe (200, sin 500)', r.status === 200, `status ${r.status}`);
r = await get('/api/courses?q=' + encodeURIComponent('"*'));
check('D10', 'Sintaxis FTS maliciosa no produce 500', r.status === 200, `status ${r.status}`);

r = await get('/api/courses?q=' + encodeURIComponent('<script>alert(1)</script>'));
const body = await r.text();
check('D11', 'Respuesta JSON (no HTML) ante XSS reflejado', (r.headers.get('content-type') || '').includes('application/json') && !body.includes('<script>'));

r = await get('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
check('D12', 'JSON malformado → 400', r.status === 400, `status ${r.status}`);
r = await get('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x'.repeat(20000) }) });
check('D13', 'Cuerpo sobredimensionado → 413', r.status === 413, `status ${r.status}`);

r = await get('/.env'); check('D14', 'Archivo sensible /.env no se sirve (404)', r.status === 404, `status ${r.status}`);

for (const x of res) console.log(`${x.ok ? 'PASS' : 'FAIL'} ${x.id} ${x.desc}${x.det ? ' · ' + x.det : ''}`);
const fails = res.filter(x => !x.ok).length;
console.log(`\nDAST-lite: ${res.length - fails}/${res.length} controles OK`);
process.exit(fails ? 1 : 0);

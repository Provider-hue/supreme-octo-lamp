/* Banner feature tests: pure functions + endpoint wiring + JSON body-limit.
   No local DB — service paths that reach Prisma expect 500 (proves route wired). */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_secret_banner';
delete process.env.DATABASE_URL;

const jwt = require('jsonwebtoken');
const { _internals } = require('./src/services/broadcast.service');
const { decodeAndValidateImage, isBannerCleanupDue } = _internals;

const results = [];
function t(name, ok, extra) {
  results.push((ok ? 'PASS' : 'FAIL') + ': ' + name + (extra ? ' [' + extra + ']' : ''));
}

/* ---------- unit: decodeAndValidateImage ---------- */
const jpegBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 1)]);
const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 2)]);

try {
  const out = decodeAndValidateImage(jpegBuf.toString('base64'));
  t('valid JPEG accepted, bytes preserved', out[0] === 0xff && out[1] === 0xd8 && out.length === jpegBuf.length);
} catch (e) { t('valid JPEG accepted', false, e.message); }

try {
  const out = decodeAndValidateImage('data:image/jpeg;base64,' + jpegBuf.toString('base64'));
  t('dataURL prefix accepted', out[0] === 0xff && out[1] === 0xd8);
} catch (e) { t('dataURL prefix accepted', false, e.message); }

try {
  const out = decodeAndValidateImage(pngBuf.toString('base64'));
  t('valid PNG accepted', out[0] === 0x89 && out[1] === 0x50);
} catch (e) { t('valid PNG accepted', false, e.message); }

try {
  decodeAndValidateImage(Buffer.from('not an image at all!!').toString('base64'));
  t('garbage rejected 400', false, 'no throw');
} catch (e) { t('garbage rejected 400', e.statusCode === 400 && /JPEG or PNG/.test(e.message)); }

try {
  const big = Buffer.concat([jpegBuf, Buffer.alloc(1024 * 1024)]);
  decodeAndValidateImage(big.toString('base64'));
  t('>1MB rejected 400', false, 'no throw');
} catch (e) { t('>1MB rejected 400', e.statusCode === 400 && /too large/.test(e.message)); }

try {
  decodeAndValidateImage('');
  t('empty rejected 400', false, 'no throw');
} catch (e) { t('empty rejected 400', e.statusCode === 400); }

try {
  decodeAndValidateImage(null);
  t('null rejected 400', false, 'no throw');
} catch (e) { t('null rejected 400', e.statusCode === 400); }

/* whitespace/newlines in base64 tolerated */
try {
  const spaced = jpegBuf.toString('base64').replace(/(.{10})/g, '$1\n');
  decodeAndValidateImage(spaced);
  t('base64 with newlines accepted', true);
} catch (e) { t('base64 with newlines accepted', false, e.message); }

/* ---------- unit: isBannerCleanupDue ---------- */
const H = 3600 * 1000;
const base = { imageData: Buffer.from([1]), completedAt: null };
const ago = (h) => new Date(Date.now() - h * H);

t('COMPLETED + 25h -> due', isBannerCleanupDue({ ...base, status: 'COMPLETED', completedAt: ago(25) }));
t('COMPLETED + 23h -> NOT due', !isBannerCleanupDue({ ...base, status: 'COMPLETED', completedAt: ago(23) }));
t('CANCELLED + 25h -> due', isBannerCleanupDue({ ...base, status: 'CANCELLED', completedAt: ago(25) }));
t('RUNNING -> NOT due', !isBannerCleanupDue({ ...base, status: 'RUNNING', completedAt: ago(99) }));
t('PAUSED -> NOT due', !isBannerCleanupDue({ ...base, status: 'PAUSED', completedAt: ago(99) }));
t('no imageData -> NOT due', !isBannerCleanupDue({ imageData: null, status: 'COMPLETED', completedAt: ago(99) }));
t('no completedAt -> NOT due', !isBannerCleanupDue({ ...base, status: 'COMPLETED', completedAt: null }));

/* ---------- endpoint wiring + body limit ---------- */
async function endpoints() {
  const app = require('./src/app');
  const server = app.listen(0);
  const port = await new Promise((res) => server.once('listening', () => res(server.address().port)));
  const B = 'http://127.0.0.1:' + port;
  const token = jwt.sign({ username: 'admin' }, process.env.JWT_SECRET);
  const auth = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

  const post = (path, body, headers) =>
    fetch(B + path, { method: 'POST', headers: headers || auth, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const get = (path, headers) => fetch(B + path, { headers: headers || auth });

  let r;

  r = await get('/api/admin/broadcast/banner', { 'Content-Type': 'application/json' });
  t('GET banner without auth -> 401', r.status === 401);

  r = await post('/api/admin/broadcast/banner', {}, { 'Content-Type': 'application/json' });
  t('POST banner without auth -> 401', r.status === 401);

  r = await post('/api/admin/broadcast/banner', {});
  let j = await r.json().catch(() => ({}));
  t('POST banner {} with auth -> 400 (zod refine)', r.status === 400, JSON.stringify(j).slice(0, 90));

  /* 150KB garbage image: must PASS body-limit (not 413), fail validation (400, before DB) */
  r = await post('/api/admin/broadcast/banner', { imageBase64: 'A'.repeat(150000), imageName: 'x.jpg' });
  t('150KB image body not 413 (json limit ok)', r.status !== 413, 'status=' + r.status);
  j = await r.json().catch(() => ({}));
  t('150KB garbage image -> 400 magic-bytes', r.status === 400 && /JPEG or PNG/.test(j.error || ''), j.error);

  /* near-limit body (~1.9MB) — still under 2mb express limit */
  r = await post('/api/admin/broadcast/banner', { imageBase64: 'B'.repeat(1900000) });
  t('~1.9MB body not 413 (2mb limit works)', r.status !== 413, 'status=' + r.status);

  /* remove:true passes validation, hits DB (expected 500 locally) — and must NOT be eaten by /:action */
  r = await post('/api/admin/broadcast/banner', { remove: true });
  j = await r.json().catch(() => ({}));
  t('POST banner remove wired (not Invalid action)', (r.status === 500 || r.status === 404) && (j.error || '') !== 'Invalid action', 'status=' + r.status);

  /* GET banner wired (DB fail locally -> 500, or 404 if DB reachable with no banner) */
  r = await get('/api/admin/broadcast/banner');
  t('GET banner wired (500/404, has JSON)', (r.status === 500 || r.status === 404), 'status=' + r.status);

  /* main start route: oversized message -> 400 zod, NOT 413 (limit applies globally) */
  r = await post('/api/admin/broadcast', { message: 'X'.repeat(150000) });
  t('start 150KB message not 413', r.status !== 413, 'status=' + r.status);
  t('start oversized message -> 400 zod', r.status === 400);

  /* start with invalid image -> 400 magic-bytes BEFORE any DB call */
  r = await post('/api/admin/broadcast', { message: 'hi', imageBase64: 'AAAA' });
  j = await r.json().catch(() => ({}));
  t('start invalid image -> 400 (validate-before-DB)', r.status === 400, j.error);

  server.close();
}

endpoints()
  .then(() => {
    console.log(results.join('\n'));
    const failed = results.filter((x) => x.startsWith('FAIL')).length;
    console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.log(results.join('\n'));
    console.error('RUNNER ERROR:', e);
    process.exit(1);
  });

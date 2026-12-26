// The two endpoints' logic, kept apart from Netlify so it can be tested with a stand-in store.
import { parseWorkbook } from './parse-workbook.mjs';
import { clean } from './clean.mjs';
import { same, json } from './auth.mjs';

const MAX_BYTES = 10 * 1024 * 1024;
export const STORE_NAME = 'advisor-scoreboard';
export const STALE_MINUTES = 26 * 60; // /api/status reports ok:false once the data is older than this

// POST /api/ingest
// Token model (fixed Dec 26, 2026 after repeated 401s):
// - The LIVE token is stored in Blobs under 'ingest-token' and read fresh on
//   every request, so changing it never needs a redeploy.
// - The INGEST_TOKEN env var is the MASTER token. A deployed function only
//   sees the env value from its last deploy, so the env var alone went stale
//   whenever the token was edited in Netlify settings — that desync was the
//   401 loop. The master token is always accepted as a fallback, and it can
//   rotate the live token without a redeploy: send it as the Bearer token
//   plus the header  x-set-ingest-token: <new value>.
// - On a 401 the response reports sentLength/expectedLength (lengths only,
//   never values) so a bad copy is diagnosable at a glance.
export async function ingest(req, store, envToken) {
  if (req.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
  const sent = ((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-ingest-token') || '').trim();
  const master = envToken ? String(envToken).trim() : '';
  let live = '';
  try { const t = await store.get('ingest-token'); if (t) live = String(t).trim(); } catch (_) {}
  const expected = live || master;
  if (!expected && !master) return json({ ok: false, error: 'INGEST_TOKEN is not set on the site.' }, 500);

  const setTo = (req.headers.get('x-set-ingest-token') || '').trim();
  if (setTo) {
    if (!master || !same(sent, master)) return json({ ok: false, error: 'Unauthorized.', sentLength: sent.length, expectedLength: master.length }, 401);
    await store.set('ingest-token', setTo);
    return json({ ok: true, tokenUpdated: true, tokenLength: setTo.length });
  }

  if (!same(sent, expected) && !(master && same(sent, master))) {
    return json({ ok: false, error: 'Unauthorized.', sentLength: sent.length, expectedLength: expected.length }, 401);
  }

  const receivedAt = new Date().toISOString();
  const type = (req.headers.get('content-type') || '').toLowerCase();
  try {
    let feed;
    if (type.includes('application/json')) {
      const body = await req.text();
      if (body.length > MAX_BYTES) return json({ ok: false, error: 'Body too large.' }, 413);
      feed = { ...JSON.parse(body), receivedAt, source: 'json' };
    } else {
      let buf;
      if (type.includes('multipart/form-data')) {
        const form = await req.formData();
        const file = form.get('file') || [...form.values()].find(v => typeof v === 'object');
        if (!file) return json({ ok: false, error: 'No file in the form (use field name "file").' }, 400);
        buf = Buffer.from(await file.arrayBuffer());
      } else {
        buf = Buffer.from(await req.arrayBuffer());
      }
      if (!buf.length) return json({ ok: false, error: 'Empty body.' }, 400);
      if (buf.length > MAX_BYTES) return json({ ok: false, error: 'File too large.' }, 413);
      if (buf[0] !== 0x50 || buf[1] !== 0x4b) return json({ ok: false, error: 'Not an .xlsx file. Send the workbook or JSON.' }, 415);
      feed = await parseWorkbook(buf, { receivedAt });
    }
    const data = clean(feed);
    await store.setJSON('latest', data);
    await store.setJSON(`months/${data.month}`, data);     // newest upload for each month
    await store.setJSON(`history/${receivedAt}`, data);
    const hours = Math.round(data.advisors.reduce((a, x) => a + x.hours, 0) * 100) / 100;
    return json({ ok: true, receivedAt, month: data.month, rosThrough: data.rosThrough, textsThrough: data.textsThrough,
      advisors: data.advisors.length, hours, storesFrom: data.storesFrom, warnings: data.warnings });
  } catch (e) {
    return json({ ok: false, error: e.message }, e.status || 422);
  }
}

// GET /api/board and GET /api/status. If BOARD_VIEW_KEY is set, both need ?key=<BOARD_VIEW_KEY>.
export async function board(req, store, viewKey) {
  const url = new URL(req.url);
  if (viewKey && !same(url.searchParams.get('key'), viewKey)) return json({ error: 'Unauthorized.' }, 401);
  const latest = await store.get('latest', { type: 'json' });
  if (url.pathname.endsWith('/status')) {
    if (!latest) return json({ ok: false, message: 'No upload yet.' }, 404);
    const ageMinutes = Math.round((Date.now() - new Date(latest.asOf || latest.receivedAt).getTime()) / 60000);
    return json({ ok: ageMinutes <= STALE_MINUTES, receivedAt: latest.receivedAt, asOf: latest.asOf, month: latest.month,
      rosThrough: latest.rosThrough, textsThrough: latest.textsThrough, ageMinutes, source: latest.source, warnings: latest.warnings });
  }
  if (!latest) return json({ error: 'No upload yet.' }, 404);
  return json(latest);
}

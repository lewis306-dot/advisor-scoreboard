// Month archive for the Service Advisor Scoreboard (built Jan 1, 2027, Shelby's request —
// same pattern as the Sales boards and Manager Scoreboard archives).
// Blobs store "advisor-scoreboard" (shared with the live feed; the live keys are never touched here):
//   archive/<YYYY-MM>                        -> the final month-end snapshot (cleaned board payload)
//   archive/<YYYY-MM>/recalc-<start>_<end>   -> a recalculated payload for a custom date range
//   archive-requests                         -> [{id, month, start, end, status, requestedAt, doneAt}]
// Routes (path /api/archive):
//   GET  ?month=YYYY-MM[&range=<start>_<end>]&key=<BOARD_VIEW_KEY>  -> the stored payload
//   GET  ?month=YYYY-MM&list=1&key=<BOARD_VIEW_KEY>                 -> {snapshot, recalcs:[{start,end}]}
//   POST {type:"recalc-request", month, start, end, key}            -> record a recalculation request
//   POST {type:"snapshot", month, payload}                 Bearer INGEST_TOKEN -> store the final snapshot
//   POST {type:"recalc-result", month, start, end, payload} Bearer INGEST_TOKEN -> store a recalc variant, mark its request done
//   GET  ?requests=pending                                 Bearer INGEST_TOKEN -> pending recalc requests
// Write auth mirrors ingest: the live token in Blobs ('ingest-token') is expected, the INGEST_TOKEN
// env var is the master and is always accepted. 401s report token lengths only. Snapshot and
// recalc-result payloads are run through clean() so archived data has exactly the live feed's shape.
import { getStore } from '@netlify/blobs';
import { same, json } from '../lib/auth.mjs';
import { clean } from '../lib/clean.mjs';

const MONTH = /^\d{4}-\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const store = () => getStore({ name: 'advisor-scoreboard', consistency: 'strong' });

async function ingestAuth(req) {
  const sent = ((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-ingest-token') || '').trim();
  const master = process.env.INGEST_TOKEN ? String(process.env.INGEST_TOKEN).trim() : '';
  let live = '';
  try { const t = await store().get('ingest-token'); if (t) live = String(t).trim(); } catch (_) {}
  const expected = live || master;
  return { ok: same(sent, expected) || (master && same(sent, master)), sentLength: sent.length, expectedLength: expected.length };
}
const viewOk = (url) => !process.env.BOARD_VIEW_KEY || same(url.searchParams.get('key'), process.env.BOARD_VIEW_KEY);
const snapKey = (month) => `archive/${month}`;
const recalcKey = (month, start, end) => `archive/${month}/recalc-${start}_${end}`;

export default async (req) => {
  const url = new URL(req.url);
  const data = store();

  if (req.method === 'GET' && url.searchParams.get('requests') === 'pending') {
    const auth = await ingestAuth(req);
    if (!auth.ok) return json({ error: 'Unauthorized.', sentLength: auth.sentLength, expectedLength: auth.expectedLength }, 401);
    const reqs = (await data.get('archive-requests', { type: 'json' }).catch(() => null)) || [];
    return json({ ok: true, pending: reqs.filter((r) => r.status === 'pending') });
  }

  if (req.method === 'GET') {
    if (!viewOk(url)) return json({ error: 'Unauthorized.' }, 401);
    const month = url.searchParams.get('month') || '';
    if (!MONTH.test(month)) return json({ error: 'Bad month.' }, 400);
    if (url.searchParams.get('list')) {
      const snapshot = Boolean(await data.getMetadata(snapKey(month)).catch(() => null));
      const { blobs } = await data.list({ prefix: `archive/${month}/recalc-` });
      const recalcs = blobs.map((b) => {
        const m = b.key.match(/recalc-(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
        return m ? { start: m[1], end: m[2] } : null;
      }).filter(Boolean);
      return json({ ok: true, month, snapshot, recalcs });
    }
    const range = url.searchParams.get('range') || '';
    let key = snapKey(month);
    if (range) {
      const [start, end] = range.split('_');
      if (!DATE.test(start || '') || !DATE.test(end || '')) return json({ error: 'Bad range.' }, 400);
      key = recalcKey(month, start, end);
    }
    const payload = await data.get(key, { type: 'json' }).catch(() => null);
    if (!payload) return json({ error: 'No archived data for that month.' }, 404);
    return json(payload);
  }

  if (req.method === 'POST') {
    let body;
    try { body = await req.json(); } catch { return json({ error: 'Bad JSON.' }, 400); }

    if (body && body.type === 'recalc-request') {
      if (!viewOk(url) && !same(body.key, process.env.BOARD_VIEW_KEY || '')) return json({ error: 'Unauthorized.' }, 401);
      const { month, start, end } = body;
      if (!MONTH.test(month || '') || !DATE.test(start || '') || !DATE.test(end || '') || start > end)
        return json({ error: 'Bad month or range.' }, 400);
      if (!start.startsWith(month) || !end.startsWith(month))
        return json({ error: 'Range must sit inside the archived month.' }, 400);
      const reqs = (await data.get('archive-requests', { type: 'json' }).catch(() => null)) || [];
      const dupe = reqs.find((r) => r.month === month && r.start === start && r.end === end && r.status === 'pending');
      if (dupe) return json({ ok: true, alreadyPending: true, id: dupe.id });
      const entry = { id: `${Date.now()}`, month, start, end, status: 'pending', requestedAt: new Date().toISOString(), doneAt: null };
      reqs.push(entry);
      await data.setJSON('archive-requests', reqs);
      return json({ ok: true, id: entry.id });
    }

    if (body && (body.type === 'snapshot' || body.type === 'recalc-result')) {
      const auth = await ingestAuth(req);
      if (!auth.ok) return json({ error: 'Unauthorized.', sentLength: auth.sentLength, expectedLength: auth.expectedLength }, 401);
      const { month, payload } = body;
      if (!MONTH.test(month || '') || !payload || !Array.isArray(payload.advisors) || !payload.advisors.length)
        return json({ error: 'Expected a month and a payload with a non-empty advisors array.' }, 400);
      let data2;
      try { data2 = clean({ ...payload, receivedAt: new Date().toISOString(), source: 'archive' }); }
      catch (e) { return json({ error: e.message }, e.status || 422); }
      data2.archiveOf = month;
      if (body.type === 'snapshot') {
        await data.setJSON(snapKey(month), data2);
        return json({ ok: true, archived: month, advisors: data2.advisors.length });
      }
      const { start, end } = body;
      if (!DATE.test(start || '') || !DATE.test(end || '')) return json({ error: 'Bad range.' }, 400);
      data2.archiveRange = [start, end];
      await data.setJSON(recalcKey(month, start, end), data2);
      const reqs = (await data.get('archive-requests', { type: 'json' }).catch(() => null)) || [];
      const hit = reqs.find((r) => r.month === month && r.start === start && r.end === end && r.status === 'pending');
      if (hit) { hit.status = 'done'; hit.doneAt = new Date().toISOString(); await data.setJSON('archive-requests', reqs); }
      return json({ ok: true, archived: month, range: [start, end] });
    }

    return json({ error: 'Unknown archive request.' }, 400);
  }

  return json({ error: 'Method not allowed.' }, 405);
};

export const config = { path: '/api/archive' };

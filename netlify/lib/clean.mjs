// Applied to every upload before it is stored: checks the shape and keeps only what the board shows.
// Board JSON:
// { month:"YYYY-MM", rosThrough:"YYYY-MM-DD", textsThrough?:"YYYY-MM-DD", asOf?, stores?:{ LFS:{...}, LCD:{...}, SFS:{...} },
//   advisors:[{ name, store, hours, ros, sales, gross, cpSales, cpRos, textRos?, textPct?, mpviRos?, videoRos?, hrsPerRo?, cpPerRo? }] }
// Store totals count every advisor. When "stores" is left out they are added up from all advisors,
// including the ones the board hides for having too few ROs.
export const STORES = ['LFS', 'LCD', 'SFS'];
const MAX_ROWS = 80;

const name = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = v => (v === null ? null : Math.round(v * 100) / 100);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));

// Text % arrives as a fraction (0.97); 97 is read as a percent. null = no Technology Utilization row (shows "—").
const share = v => { const n = num(v); return n === null ? null : r2(n > 1 ? n / 100 : n) ; };

function advisor(a, i, warnings) {
  const row = {
    name: name(a?.name),
    store: String(a?.store ?? '').trim().toUpperCase(),
    hours: r2(num(a?.hours) ?? 0),
    ros: Math.round(num(a?.ros) ?? 0),
    sales: r2(num(a?.sales) ?? 0),
    gross: r2(num(a?.gross) ?? 0),
    cpSales: r2(num(a?.cpSales) ?? 0),
    cpRos: Math.round(num(a?.cpRos) ?? 0),
    textRos: num(a?.textRos),
    textPct: share(a?.textPct),
    mpviRos: num(a?.mpviRos),
    videoRos: num(a?.videoRos),
  };
  row.hrsPerRo = num(a?.hrsPerRo) ?? (row.ros ? r2(row.hours / row.ros) : 0);
  row.cpPerRo = num(a?.cpPerRo) ?? (row.cpRos ? r2(row.cpSales / row.cpRos) : null);
  if (!row.name) { warnings.push(`Advisor row ${i + 1} has no name and was left off.`); return null; }
  if (!STORES.includes(row.store)) { warnings.push(`${row.name}: store "${a?.store}" is not LFS, LCD or SFS, so the row was left off.`); return null; }
  return row;
}

function totalsFrom(advisors) {
  const out = {};
  for (const s of STORES) {
    const list = advisors.filter(a => a.store === s);
    if (!list.length) continue;
    const sum = f => list.reduce((x, a) => x + (a[f] || 0), 0);
    out[s] = { sales: r2(sum('sales')), gross: r2(sum('gross')), ros: sum('ros'), hours: r2(sum('hours')), cpSales: r2(sum('cpSales')), cpRos: sum('cpRos') };
  }
  return out;
}

export function clean(feed) {
  const errs = [];
  if (!feed || typeof feed !== 'object') errs.push('Body is not a JSON object.');
  else {
    if (!/^\d{4}-\d{2}$/.test(feed.month || '')) errs.push('"month" must be YYYY-MM.');
    if (!isDate(feed.rosThrough)) errs.push('"rosThrough" must be the last closed-RO date, as YYYY-MM-DD.');
    if (feed.textsThrough != null && !isDate(feed.textsThrough)) errs.push('"textsThrough" must be YYYY-MM-DD.');
    if (!Array.isArray(feed.advisors) || !feed.advisors.length) errs.push('"advisors" must be a non-empty array.');
  }
  if (errs.length) { const e = new Error(errs.join(' ')); e.status = 400; throw e; }

  const warnings = (Array.isArray(feed.warnings) ? feed.warnings : []).map(String).slice(0, 30);
  const advisors = feed.advisors.slice(0, MAX_ROWS).map((a, i) => advisor(a, i, warnings)).filter(Boolean);
  if (!advisors.length) { const e = new Error('No usable advisor rows.'); e.status = 422; throw e; }

  const summed = totalsFrom(advisors);
  let stores = summed, storesFrom = 'advisors';
  if (feed.stores && typeof feed.stores === 'object') {
    stores = {}; storesFrom = 'feed';
    for (const s of STORES) {
      const t = feed.stores[s];
      if (!t) { if (summed[s]) stores[s] = summed[s]; continue; }
      stores[s] = { sales: r2(num(t.sales) ?? 0), gross: r2(num(t.gross) ?? 0), ros: Math.round(num(t.ros) ?? 0), hours: r2(num(t.hours) ?? 0), cpSales: r2(num(t.cpSales) ?? 0), cpRos: Math.round(num(t.cpRos) ?? 0) };
      const a = summed[s];
      if (a && (Math.abs(a.ros - stores[s].ros) > 0 || Math.abs(a.hours - stores[s].hours) > 0.5))
        warnings.push(`${s}: store totals (${stores[s].ros} ROs, ${stores[s].hours} hrs) differ from the advisor rows (${a.ros} ROs, ${a.hours} hrs).`);
    }
  }

  return {
    schema: 1,
    source: feed.source || 'json',
    asOf: typeof feed.asOf === 'string' && !isNaN(Date.parse(feed.asOf)) ? feed.asOf : null,
    receivedAt: feed.receivedAt,
    month: feed.month,
    rosThrough: feed.rosThrough,
    textsThrough: feed.textsThrough || null,
    stores, storesFrom,
    advisors,
    warnings,
  };
}

// Turns the Service Top Gun MTD workbook (the one built from Tekion Advisor Performance + Technology Utilization)
// into the board's JSON. Used by the ingest function on Netlify and by scripts/parse-local.mjs for testing.
//
// It reads the sheet whose header row has "Advisor" and "Store" (the "Top Gun ... MTD" sheet):
//  - the title line "SERVICE TOP GUN — December 1–17, 2026 MTD"          -> month, rosThrough
//  - the subtitle's "Text/MPVI/video Dec 1–16"                          -> textsThrough
//  - one row per advisor, with columns found by header name, so they can move:
//    Advisor, Store, CP $ per RO, CP # Tickets, Total Sales Customer Pay, Total Sales, Total Hours Sold,
//    Total # Tickets, Hours per RO, ROs w/ Sent Texts, Text %, ROs w/ MPVI, ROs w/ Inspection Video
// Store totals are not read from the notes: the site adds them up from every advisor row.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

// Charts and pictures aren't needed, and ExcelJS crashes on chart-only drawings, so drawings and charts
// are taken out of the file (and unhooked from the sheets) before loading.
async function withoutDrawings(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/(drawings|charts)\//.test(name)) {
      zip.remove(name);
    } else if (/^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(name)) {
      const xml = await zip.file(name).async('string');
      zip.file(name, xml.replace(/<Relationship\b[^>]*\/relationships\/drawing"[^>]*\/>/g, ''));
    } else if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      const xml = await zip.file(name).async('string');
      zip.file(name, xml.replace(/<drawing\b[^>]*\/>/g, ''));
    }
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// ExcelJS cell values can be rich text, formulas, hyperlinks or dates; flatten to plain values.
function plain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return plain(v.result);
    if (Array.isArray(v.richText)) return v.richText.map(t => t.text).join('');
    if ('text' in v) return v.text;
    if ('error' in v) return null;
  }
  return v;
}
function rowsOf(ws) {
  const out = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals = [];
    for (let c = 1; c <= ws.columnCount; c++) vals.push(plain(row.getCell(c).value));
    out[n - 1] = vals;
  });
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
  return out;
}
const num = v => (v === null || v === undefined || v === '' || v instanceof Date || isNaN(Number(v)) ? null : Number(v));
const text = v => (v === null || v === undefined ? '' : String(v));
const low = v => text(v).replace(/\s+/g, ' ').trim().toLowerCase();
const pad = n => String(n).padStart(2, '0');

const COLS = [
  ['name', h => h === 'advisor'],
  ['store', h => h === 'store'],
  ['cpPerRo', h => /^cp \$ ?(per|\/) ?ro$/.test(h)],
  ['cpRos', h => /^cp # ?(tickets|ros)$/.test(h)],
  ['cpSales', h => /^total sales customer pay$|^cp sales$/.test(h)],
  ['sales', h => h === 'total sales'],
  ['hours', h => /^total hours sold$/.test(h)],
  ['ros', h => /^total # ?(tickets|ros)$/.test(h)],
  ['hrsPerRo', h => /^hours (per|\/) ?ro$/.test(h)],
  ['textRos', h => /^ros w\/ sent texts$/.test(h)],
  ['textPct', h => h === 'text %'],
  ['mpviRos', h => /^ros w\/ mpvi$/.test(h)],
  ['videoRos', h => /^ros w\/ inspection video$/.test(h)],
];
const NEED = ['name', 'store', 'hours', 'ros', 'sales'];

function monthDate(mon, day, year) {
  const m = MONTHS.indexOf(String(mon).slice(0, 3).toLowerCase());
  return m < 0 ? null : `${year}-${pad(m + 1)}-${pad(+day)}`;
}

export async function parseWorkbook(buffer, { receivedAt = new Date().toISOString() } = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await withoutDrawings(buffer));
  const warnings = [];

  let ws, R, hi = -1;
  for (const w of wb.worksheets) {
    const rows = rowsOf(w);
    const i = rows.findIndex(r => r.some(v => low(v) === 'advisor') && r.some(v => low(v) === 'store'));
    if (i >= 0) { ws = w; R = rows; hi = i; break; }
  }
  if (!ws) throw new Error('Could not find the advisor table (a header row with "Advisor" and "Store").');

  const header = R[hi].map(low);
  const col = {};
  for (const [key, test] of COLS) { const c = header.findIndex(test); if (c >= 0) col[key] = c; }
  const missing = NEED.filter(k => col[k] === undefined);
  if (missing.length) throw new Error(`The advisor table is missing these columns: ${missing.join(', ')}.`);
  for (const k of ['cpSales', 'cpRos', 'textPct']) if (col[k] === undefined) warnings.push(`No "${k}" column found; it will show as blank.`);

  // Dates from the lines above the header
  const top = R.slice(0, hi).flat().map(text).join(' \u2022 ');
  let month = null, rosThrough = null, textsThrough = null;
  const t = /([A-Za-z]{3,9})\.?\s+\d{1,2}\s*[\u2013\u2014-]\s*(\d{1,2}),?\s+(\d{4})/.exec(top);
  if (t) { rosThrough = monthDate(t[1], t[2], t[3]); month = rosThrough && rosThrough.slice(0, 7); }
  const tx = /text[^\u2022]*?([A-Za-z]{3,9})\.?\s+\d{1,2}\s*[\u2013\u2014-]\s*(\d{1,2})/i.exec(top);
  if (tx && month) textsThrough = monthDate(tx[1], tx[2], month.slice(0, 4));
  if (!rosThrough) throw new Error('Could not read the month and dates from the title line (for example "December 1–17, 2026").');
  if (!textsThrough) warnings.push('Could not read the text/MPVI dates from the subtitle; the board will leave them off.');

  const val = (r, k) => (col[k] === undefined ? null : r[col[k]]);
  const advisors = [];
  for (const r of R.slice(hi + 1)) {
    const n = text(val(r, 'name')).trim();
    if (!n) continue;
    if (/^(total|store|grand)/i.test(n)) break;
    advisors.push({
      name: n, store: text(val(r, 'store')).trim(),
      hours: num(val(r, 'hours')), ros: num(val(r, 'ros')), sales: num(val(r, 'sales')),
      cpSales: num(val(r, 'cpSales')), cpRos: num(val(r, 'cpRos')), cpPerRo: num(val(r, 'cpPerRo')),
      hrsPerRo: num(val(r, 'hrsPerRo')),
      textRos: num(val(r, 'textRos')), textPct: num(val(r, 'textPct')),
      mpviRos: num(val(r, 'mpviRos')), videoRos: num(val(r, 'videoRos')),
    });
  }
  return { source: 'xlsx', receivedAt, month, rosThrough, textsThrough, advisors, warnings };
}

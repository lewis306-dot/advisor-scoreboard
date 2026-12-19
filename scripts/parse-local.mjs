// Usage: node scripts/parse-local.mjs <workbook.xlsx | board.json> [out.json]
// Shows what the site would read from a workbook or JSON, without uploading it.
import { readFile, writeFile } from 'node:fs/promises';
import { parseWorkbook } from '../netlify/lib/parse-workbook.mjs';
import { clean } from '../netlify/lib/clean.mjs';

const [, , inFile, outFile] = process.argv;
const raw = await readFile(inFile);
const data = clean(/\.json$/i.test(inFile) ? JSON.parse(raw) : await parseWorkbook(raw));
if (outFile) await writeFile(outFile, JSON.stringify(data, null, 1));
console.log(JSON.stringify({
  month: data.month, rosThrough: data.rosThrough, textsThrough: data.textsThrough,
  advisors: data.advisors.length, storesFrom: data.storesFrom, stores: data.stores,
  hidden: data.advisors.filter(a => a.ros < 10).map(a => `${a.name} (${a.ros})`),
  warnings: data.warnings,
}, null, 1));

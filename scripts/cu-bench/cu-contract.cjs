'use strict';
/*
 * cu-contract.cjs - deterministic END-STATE contracts for bench legs (no model calls).
 * A leg's verdict is PASS only when its contract predicate holds on the produced files;
 * a model's "DONE:" text or a count of ok steps never makes a PASS.
 *
 * L8 family (l8 / l8u / l8p - same required workbook content, different channels):
 *   - L8-result.xlsx is a readable zip workbook (first sheet parsed from the XML);
 *   - data intact: A1:E1 headers and D/E (qty, price) of rows 2..41 equal the fixture CSV;
 *   - F1 = "amount"; F2..F41 = qty*price of their row AND carry a formula;
 *   - A44:A47 = Minuman, Makanan, Snack, Kebutuhan (goal order); B44:B47 = the category
 *     totals computed from the fixture AND carry a SUMIF formula;
 *   - B49 = unit price of "Kopi Tubruk" AND carries a VLOOKUP formula;
 *   - A1:F1 bold (cell style -> cellXfs fontId -> font has <b/>);
 *   - a chart part (xl/charts/chartN.xml) is inside the workbook;
 *   - L8-result.pdf is a PDF ("%PDF-" header, "%%EOF" trailer, > 1000 bytes).
 * Not checked (they differ between the l8 / l8u / l8u-plan goal texts): the labels in
 * A43/B43/A49 and the number format.
 */
const fs = require('node:fs');
const zlib = require('node:zlib');

function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Error('ZIP_NO_EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw Error('ZIP_BAD_CDIR');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries.set(name, { method, csize, local });
    p += 46 + nlen + xlen + clen;
  }
  return {
    names: [...entries.keys()],
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const q = e.local;
      if (buf.readUInt32LE(q) !== 0x04034b50) throw Error('ZIP_BAD_LOCAL');
      const start = q + 30 + buf.readUInt16LE(q + 26) + buf.readUInt16LE(q + 28);
      const data = buf.subarray(start, start + e.csize);
      if (e.method === 0) return data.toString('utf8');
      if (e.method === 8) return zlib.inflateRawSync(data).toString('utf8');
      throw Error('ZIP_METHOD_' + e.method);
    },
  };
}

const unxml = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function readFirstSheet(zip) {
  const wb = zip.read('xl/workbook.xml') || '';
  const rels = zip.read('xl/_rels/workbook.xml.rels') || '';
  const rid = (/<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb) || [])[1];
  let target = null;
  if (rid) { const m = new RegExp('<Relationship\\b[^>]*Id="' + rid + '"[^>]*Target="([^"]+)"').exec(rels) || new RegExp('<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="' + rid + '"').exec(rels); if (m) target = m[1]; }
  const sheetPath = target ? (target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '')) : 'xl/worksheets/sheet1.xml';
  const sheet = zip.read(sheetPath);
  if (!sheet) throw Error('SHEET_MISSING ' + sheetPath);
  const sst = [];
  const ss = zip.read('xl/sharedStrings.xml') || '';
  for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) sst.push(unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')));
  const cells = {};
  for (const m of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = m[1], inner = m[2] || '';
    const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1];
    if (!ref) continue;
    const t = (/\bt="([^"]+)"/.exec(attrs) || [])[1] || 'n';
    const s = Number((/\bs="(\d+)"/.exec(attrs) || [])[1] || 0);
    const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
    const fm = /<f\b[^>]*?(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
    let value = null;
    if (t === 's' && v !== undefined) value = sst[Number(v)] ?? null;
    else if (t === 'inlineStr') value = unxml([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
    else if (t === 'str' || t === 'e') value = v !== undefined ? unxml(v) : null;
    else if (t === 'b') value = v === '1';
    else if (v !== undefined) value = Number(v);
    cells[ref] = { value, style: s, formula: fm ? unxml(fm[1] || '') : null, hasFormula: !!fm };
  }
  const styles = zip.read('xl/styles.xml') || '';
  const fontsXml = (/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/.exec(styles) || [])[1] || '';
  const fonts = [...fontsXml.matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].map(m => /<b\s*\/>|<b\s+val="(1|true)"\s*\/>/.test(m[1] || ''));
  const xfsXml = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles) || [])[1] || '';
  const xfs = [...xfsXml.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)].map(m => Number((/\bfontId="(\d+)"/.exec(m[1]) || [])[1] || 0));
  const bold = ref => { const c = cells[ref]; return !!c && fonts[xfs[c.style] ?? 0] === true; };
  return { sheetPath, cells, bold };
}

function fixture(csvFile) {
  const lines = fs.readFileSync(csvFile, 'utf8').trim().split(/\r?\n/);
  const header = lines[0].split(',');
  const rows = lines.slice(1).map(l => { const p = l.split(','); return { date: p[0], product: p[1], category: p[2], qty: Number(p[3]), price: Number(p[4]) }; });
  const totals = {};
  for (const r of rows) totals[r.category] = (totals[r.category] || 0) + r.qty * r.price;
  const kopi = rows.find(r => r.product === 'Kopi Tubruk');
  return { header, rows, totals, kopiPrice: kopi ? kopi.price : null };
}

const near = (a, b) => typeof a === 'number' && Number.isFinite(a) && Math.abs(a - b) < 0.01;
const CATEGORY_ORDER = ['Minuman', 'Makanan', 'Snack', 'Kebutuhan'];

function checkL8({ xlsx, pdf, csv }) {
  const checks = [];
  const add = (name, passed, detail) => { checks.push({ name, passed: !!passed, ...(detail !== undefined ? { detail } : {}) }); return !!passed; };
  const fx = fixture(csv);
  if (!add('xlsx exists', fs.existsSync(xlsx), xlsx)) return finish(checks, pdf, add);
  let sheet;
  try { sheet = readFirstSheet(readZip(xlsx)); add('xlsx readable as zip workbook', true); }
  catch (e) { add('xlsx readable as zip workbook', false, String(e.message || e)); return finish(checks, pdf, add); }
  const c = ref => sheet.cells[ref] || { value: null, hasFormula: false, formula: null };
  const hdr = ['A1', 'B1', 'C1', 'D1', 'E1'].map(r => c(r).value);
  add('headers A1:E1 intact', hdr.join('|') === fx.header.join('|'), hdr);
  const badData = [];
  fx.rows.forEach((r, i) => { const row = i + 2; if (!near(c('D' + row).value, r.qty) || !near(c('E' + row).value, r.price)) badData.push(row); });
  add('data rows 2..41 qty/price intact', badData.length === 0, badData.slice(0, 5));
  add('F1 = "amount"', String(c('F1').value ?? '').trim().toLowerCase() === 'amount', c('F1').value);
  const badF = [], noFormulaF = [];
  fx.rows.forEach((r, i) => { const row = i + 2; if (!near(c('F' + row).value, r.qty * r.price)) badF.push(row); if (!c('F' + row).hasFormula) noFormulaF.push(row); });
  add('F2:F41 = qty*price', badF.length === 0, badF.slice(0, 5));
  add('F2:F41 are formulas', noFormulaF.length === 0, noFormulaF.slice(0, 5));
  const labels = [44, 45, 46, 47].map(r => String(c('A' + r).value ?? '').trim());
  add('A44:A47 categories in goal order', labels.join('|') === CATEGORY_ORDER.join('|'), labels);
  const badT = CATEGORY_ORDER.filter((cat, k) => !near(c('B' + (44 + k)).value, fx.totals[cat]));
  add('B44:B47 category totals', badT.length === 0, CATEGORY_ORDER.map((cat, k) => [cat, c('B' + (44 + k)).value, fx.totals[cat]]));
  add('B44:B47 are SUMIF formulas', [44, 45, 46, 47].every(r => c('B' + r).hasFormula && /SUMIF/i.test(c('B' + r).formula || 'SUMIF')), [44, 45, 46, 47].map(r => c('B' + r).formula));
  add('B49 = Kopi Tubruk price', near(c('B49').value, fx.kopiPrice), [c('B49').value, fx.kopiPrice]);
  add('B49 is a VLOOKUP formula', c('B49').hasFormula && /VLOOKUP/i.test(c('B49').formula || ''), c('B49').formula);
  add('A1:F1 bold', ['A1', 'B1', 'C1', 'D1', 'E1', 'F1'].every(sheet.bold));
  let charts = [];
  try { charts = readZip(xlsx).names.filter(n => /^xl\/charts\/chart\d+\.xml$/.test(n)); } catch {}
  add('chart part inside workbook', charts.length > 0, charts);
  return finish(checks, pdf, add);
}

function finish(checks, pdf, add) {
  let ok = false, size = 0;
  try { const b = fs.readFileSync(pdf); size = b.length; ok = size > 1000 && b.subarray(0, 5).toString('latin1') === '%PDF-' && b.subarray(Math.max(0, size - 1024)).toString('latin1').includes('%%EOF'); } catch {}
  add('pdf exists and is a PDF', ok, { pdf, size });
  return { contract: checks.every(x => x.passed) ? 'PASS' : 'FAIL', checks, failed: checks.filter(x => !x.passed).map(x => x.name) };
}

const LBASE = 'C:\\Users\\jrxid\\cu-l8l14';
function contractFor(scenario) {
  if (['l8', 'l8u', 'l8p'].includes(scenario)) {
    const dir = LBASE + '\\work\\' + scenario;
    return () => checkL8({ xlsx: dir + '\\L8-result.xlsx', pdf: dir + '\\L8-result.pdf', csv: LBASE + '\\templates\\l8\\sales.csv' });
  }
  return null;
}

module.exports = { contractFor, checkL8, readZip, readFirstSheet };

if (require.main === module) {
  // node cu-contract.cjs <xlsx> <pdf> [csv]  - offline check of any produced pair
  const [xlsx, pdf, csv] = process.argv.slice(2);
  console.log(JSON.stringify(checkL8({ xlsx, pdf, csv: csv || LBASE + '\\templates\\l8\\sales.csv' }), null, 1));
}

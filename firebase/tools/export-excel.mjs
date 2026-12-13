// Firestore'daki tüm üst düzey koleksiyonları tek bir Excel dosyasına aktarır (her koleksiyon bir sayfa).
// Sadece okur; veritabanında hiçbir şeyi değiştirmez.
//
//   node tools/export-excel.mjs                    → anonim (varsayılan): ad/e-posta çıkarılır, uid'ler takma kimliğe çevrilir
//   node tools/export-excel.mjs --full             → kişisel veriler dahil ham dışa aktarım
//   node tools/export-excel.mjs --out=veri.xlsx    → çıktı dosyasının adı
//   node tools/export-excel.mjs --only=measurements,sessions   → sadece seçilen koleksiyonlar
//   node tools/export-excel.mjs --no-report        → HTML raporu (harita + grafikler) üretme
//
// Çıktı: astronode-export-TARİH.xlsx  ve  astronode-rapor-TARİH.html (tarayıcıda açılır)
//
// Kimlik: GOOGLE_APPLICATION_CREDENTIALS=./service-account.json (bkz. _admin.mjs)
import { createHmac, randomBytes } from 'node:crypto';
import ExcelJS from 'exceljs';
import { Timestamp, GeoPoint, DocumentReference } from 'firebase-admin/firestore';
import { writeFileSync } from 'node:fs';
import { db } from './_admin.mjs';
import { SHEET_NAMES, SHEET_ORDER, COLUMN_LABELS, VALUE_LABELS, TIERS, tierOf, bortleFromMpsas, findRegion, toTrDate } from './_export-meta.mjs';
import { buildReport, renderReportHtml } from './_report.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const FULL = process.argv.includes('--full');
const OUT = arg('out') || `astronode-export-${new Date().toISOString().slice(0, 10)}${FULL ? '-full' : ''}.xlsx`;
const ONLY = arg('only')?.split(',').map((s) => s.trim()).filter(Boolean);
const REPORT = !process.argv.includes('--no-report');
const REPORT_OUT = OUT.replace(/export/, 'rapor').replace(/\.xlsx$/i, '') + '.html';

// Hassas/gizli kayıtlar hiç dışa aktarılmaz.
const SKIP_COLLECTIONS = new Set(['session_codes']);

// Anonim modda tamamen çıkarılan alanlar (kişiyi doğrudan tanımlayan bilgiler).
const PII_FIELDS = new Set([
  'email', 'contact_email', 'display_name', 'displayName', 'observer_name', 'observerName',
  'organizer_name', 'creatorName', 'requester_name', 'author_name', 'phone',
  'code', // etkinlik katılım kodu: davetli etkinliklere giriş anahtarı, paylaşılmamalı
]);
// Anonim modda takma kimliğe çevrilen alanlar: aynı kişi her sayfada aynı kimliği alır,
// böylece gözlemci bazlı analiz yapılabilir ama gerçek uid paylaşılmaz.
const ID_FIELDS = /(^|_)uid$|Uid$|^created_by$|^createdBy$|^device_id$|^participant_ids$|^participantIds$|^adminUids$/;

const salt = randomBytes(16); // her çalıştırmada yeni: farklı dışa aktarımlar birbirine bağlanamaz
const pseudo = (v) => (typeof v === 'string' && v ? 'u_' + createHmac('sha256', salt).update(v).digest('hex').slice(0, 10) : v);

function toCell(v, key = '') {
  if (v === null || v === undefined) return null;
  if (v instanceof Timestamp) return toTrDate(v.toDate());
  if (typeof v === 'boolean') return v ? 'Evet' : 'Hayır';
  // Bazı zaman alanları milisaniye sayı olarak tutuluyor (ör. users.last_active_at)
  if (typeof v === 'number' && /(_at|At)$/.test(key) && v > 1e12 && v < 1e13) return toTrDate(new Date(v));
  if (v instanceof DocumentReference) return v.path;
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' && x !== null ? JSON.stringify(plain(x)) : x)).join(', ');
  if (typeof v === 'object') return JSON.stringify(plain(v));
  return v;
}
function plain(v) {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v instanceof GeoPoint) return { lat: v.latitude, lon: v.longitude };
  if (v instanceof DocumentReference) return v.path;
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

// İç içe alanları "a.b" sütunlarına, GeoPoint'i ".lat/.lon" sütunlarına açar.
function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    if (!FULL && PII_FIELDS.has(k)) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    let val = v;
    if (!FULL && ID_FIELDS.test(k)) val = Array.isArray(v) ? v.map(pseudo) : pseudo(v);
    if (val instanceof GeoPoint) {
      // Anonim modda ~100 m'ye yuvarlanır: gözlemcinin evi tam nokta olarak paylaşılmasın
      const r = (x) => (FULL ? x : Math.round(x * 1000) / 1000);
      out[`${key}.lat`] = r(val.latitude);
      out[`${key}.lon`] = r(val.longitude);
    } else if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Timestamp) && !(val instanceof DocumentReference)) {
      flatten(val, key, out);
    } else {
      out[key] = toCell(VALUE_LABELS[key]?.[val] ?? val, k);
    }
  }
  return out;
}

// Ölçümlere analiz için hesaplanmış sütunlar: il, ilçe, karanlık sınıfı
function enrichMeasurement(row, data) {
  if (data.location) {
    const r = findRegion(data.location.latitude, data.location.longitude);
    row._province = r?.admin1 ?? null;
    row._district = r?.admin2 ?? null;
  }
  if (typeof data.sqm_value === 'number') {
    row._tier = tierOf(Number.isInteger(data.bortle_class) ? data.bortle_class : bortleFromMpsas(data.sqm_value)).name;
  }
  return row;
}
const MEASUREMENT_FIRST = ['timestamp', 'sqm_value', 'bortle_class', '_tier', '_province', '_district', 'location.lat', 'location.lon',
  'altitude', 'session_name', 'weather.cloud_cover', 'moon.illumination', 'moon.phase', 'weather.temperature', 'weather.humidity',
  'observer_uid', 'is_test'];

const columnLabel = (c) => COLUMN_LABELS[c] || c;

function addSheet(wb, title, rows, firstCols = []) {
  const all = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cols = [...firstCols.filter((c) => all.includes(c)), ...all.filter((c) => !firstCols.includes(c))];
  const idIdx = cols.findIndex((c) => c === 'id');
  if (idIdx > 0) cols.push(...cols.splice(idIdx, 1)); // teknik kayıt no sona
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.columns = cols.map((c) => {
    const sample = rows.slice(0, 200).map((r) => (r[c] instanceof Date ? 16 : String(r[c] ?? '').length));
    return { header: columnLabel(c), key: c, width: Math.min(45, Math.max(10, columnLabel(c).length + 2, ...sample.map((n) => n + 2))) };
  });
  ws.addRows(rows);
  const head = ws.getRow(1);
  head.font = { bold: true };
  head.alignment = { vertical: 'middle', wrapText: true };
  head.height = 32;
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FB' } };
  cols.forEach((c, i) => {
    if (columnLabel(c) !== c && !c.startsWith('_')) head.getCell(i + 1).note = `Alan adı: ${c}`;
    if (c.startsWith('_')) head.getCell(i + 1).note = 'Rapor için hesaplandı (veritabanında yok)';
    const col = ws.getColumn(i + 1);
    if (rows.some((r) => r[c] instanceof Date)) col.numFmt = 'dd.mm.yyyy hh:mm';
    else if (/mpsas|sqm_value|^best_/.test(c)) col.numFmt = '0.00';
    else if (/\.(lat|lon)$/.test(c)) col.numFmt = '0.0000';
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (cols.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return { ws, cols };
}

const wb = new ExcelJS.Workbook();
wb.creator = 'AstroNode export';
const summary = wb.addWorksheet('Özet');

const collections = (await db.listCollections()).map((c) => c.id)
  .filter((id) => !SKIP_COLLECTIONS.has(id) && (!ONLY || ONLY.includes(id)))
  .sort((a, b) => {
    const ia = SHEET_ORDER.indexOf(a), ib = SHEET_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });

const raw = new Map(); // rapor için ham belgeler
const counts = [];
for (const name of collections) {
  const snap = await db.collection(name).get();
  raw.set(name, snap.docs);
  const idCol = !FULL && name === 'users' ? 'Kullanıcı (takma kimlik)' : 'id';
  let rows = snap.docs.map((d) => ({ [idCol]: !FULL && name === 'users' ? pseudo(d.id) : d.id, ...flatten(d.data()) }));
  if (name === 'measurements') {
    rows = rows.map((r, i) => enrichMeasurement(r, snap.docs[i].data()))
      .sort((a, b) => (b.timestamp?.getTime?.() ?? 0) - (a.timestamp?.getTime?.() ?? 0));
  }
  const { ws, cols } = addSheet(wb, SHEET_NAMES[name] || name, rows, name === 'measurements' ? MEASUREMENT_FIRST : ['name', 'date', 'status']);
  // mpsas sütununda renk skalası: koyu = karanlık gökyüzü (haritayla aynı mavi)
  const vi = cols.indexOf('sqm_value');
  if (vi >= 0 && rows.length) {
    const L = ws.getColumn(vi + 1).letter;
    ws.addConditionalFormatting({ ref: `${L}2:${L}${rows.length + 1}`, rules: [{ type: 'colorScale', priority: 1,
      cfvo: [{ type: 'min' }, { type: 'max' }], color: [{ argb: 'FFFFFFFF' }, { argb: 'FF519CED' }] }] });
  }
  counts.push([SHEET_NAMES[name] || name, rows.length]);
  console.log(`${name}: ${rows.length} kayıt, ${cols.length} sütun`);
}

// İller sayfası + HTML rapor (ölçümler dahilse)
let report = null;
if (raw.has('measurements')) {
  const sessions = new Map((raw.get('sessions') || (await db.collection('sessions').get()).docs).map((d) => [d.id, d.data()]));
  report = buildReport(raw.get('measurements').map((d) => d.data()), sessions, { anonymous: !FULL });
  const provRows = report.provinces.map((p) => ({ 'İl': p.name, 'Ölçüm sayısı': p.n, 'İlçe sayısı': p.districts,
    'Ortanca mpsas': p.median, 'En karanlık mpsas': p.best, 'Tipik karanlık sınıfı': TIERS[p.tier - 1].name }));
  const { ws } = addSheet(wb, 'İller (özet)', provRows);
  ws.getColumn(4).numFmt = '0.00'; ws.getColumn(5).numFmt = '0.00';
  // Özet'ten hemen sonra gelsin
  const order = wb.worksheets; // ExcelJS kopya dizi döndürür; sıra orderNo ile belirlenir
  order.splice(1, 0, order.pop());
  order.forEach((w, i) => { w.orderNo = i; });
}

// Özet + okuma kılavuzu
summary.columns = [{ width: 34 }, { width: 90 }];
const line = (a = '', b = '', style) => { const r = summary.addRow([a, b]); if (style) r.font = style; r.alignment = { wrapText: true, vertical: 'top' }; return r; };
line('AstroNode veri dışa aktarımı', '', { bold: true, size: 14 });
line('Oluşturulma', toTrDate(new Date()).toISOString().slice(0, 16).replace('T', ' ') + ' (TR saati)');
line('Mod', FULL ? 'TAM — kişisel veriler dahil, paylaşırken dikkat' : 'Anonim — ad/e-posta yok, kullanıcılar takma kimlikle (u_…) gösterilir; takma kimlikler sayfalar arasında tutarlıdır');
if (report) line('Görsel rapor', `${REPORT_OUT.split(/[\\/]/).pop()} — tarayıcıda açılır: harita, grafikler ve özet yorumlar`);
line();
line('Sayfa', 'Kayıt sayısı', { bold: true });
if (report) line('İller (özet)', `${report.provinces.length} il — ölçümlerin il bazında özeti`);
counts.forEach(([n, c]) => line(n, c));
line();
line('Nasıl okunur?', '', { bold: true });
line('Gökyüzü parlaklığı (mpsas)', 'SQM cihazının ölçtüğü değer. SAYI BÜYÜDÜKÇE GÖKYÜZÜ DAHA KARANLIK. Şehir 16–18, karanlık alan 21,5–22. 1 mpsas fark ≈ 2,5 kat parlaklık farkı. Sütundaki mavi ton koyulaştıkça gökyüzü karanlık.');
line('Bortle sınıfı', '1 (en karanlık) – 9 (şehir merkezi). "Karanlık sınıfı" sütunu bunları 5 gruba toplar:');
TIERS.forEach((t) => line(`   ${t.name} (Bortle ${t.bortle})`, `mpsas ${t.range} — ${t.desc}`));
line('Zamanlar', 'Tüm tarih/saatler Türkiye saatidir (UTC+3).');
line('İl / İlçe', 'Ölçüm konumundan hesaplandı (veritabanında yok). Türkiye dışı ölçümlerde boştur.');
line('Test ölçümleri', '"Test ölçümü mü?" = Evet olan satırlar deneme amaçlıdır; analizde filtreleyip çıkarın.');
line('Sütun adları', 'Başlık hücresinin üstüne gelince veritabanındaki asıl alan adı görünür.');
line('Filtre', 'Her sayfada başlık satırında filtre okları var; ilk satır kaydırırken sabit kalır.');

// Dosya Excel'de/tarayıcıda açıksa Windows üzerine yazdırmaz (EBUSY/EPERM): saat ekli yeni adla yaz.
async function writeSafely(path, write) {
  try { await write(path); return path; } catch (e) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    const alt = path.replace(/(\.\w+)$/, `-${new Date().toTimeString().slice(0, 5).replace(':', '')}$1`);
    console.log(`\n"${path}" açık olduğu için üzerine yazılamadı (dosyayı kapatabilirsin). Yeni adla yazılıyor: ${alt}`);
    await write(alt); return alt;
  }
}

console.log('');
if (report && REPORT) {
  const html = renderReportHtml(report);
  const p = await writeSafely(REPORT_OUT, async (f) => writeFileSync(f, html));
  console.log(`Yazıldı: ${p}  (çift tıklayıp tarayıcıda aç)`);
}
const xlsxPath = await writeSafely(OUT, (f) => wb.xlsx.writeFile(f));
console.log(`Yazıldı: ${xlsxPath}${FULL ? '  (UYARI: kişisel veriler içerir)' : ''}`);
process.exit(0);

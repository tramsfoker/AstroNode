// Firestore'daki tüm üst düzey koleksiyonları tek bir Excel dosyasına aktarır (her koleksiyon bir sayfa).
// Sadece okur; veritabanında hiçbir şeyi değiştirmez.
//
//   node tools/export-excel.mjs                    → anonim (varsayılan): ad/e-posta çıkarılır, uid'ler takma kimliğe çevrilir
//   node tools/export-excel.mjs --full             → kişisel veriler dahil ham dışa aktarım
//   node tools/export-excel.mjs --out=veri.xlsx    → çıktı dosyasının adı
//   node tools/export-excel.mjs --only=measurements,sessions   → sadece seçilen koleksiyonlar
//
// Kimlik: GOOGLE_APPLICATION_CREDENTIALS=./service-account.json (bkz. _admin.mjs)
import { createHmac, randomBytes } from 'node:crypto';
import ExcelJS from 'exceljs';
import { Timestamp, GeoPoint, DocumentReference } from 'firebase-admin/firestore';
import { db } from './_admin.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const FULL = process.argv.includes('--full');
const OUT = arg('out') || `astronode-export-${new Date().toISOString().slice(0, 10)}${FULL ? '-full' : ''}.xlsx`;
const ONLY = arg('only')?.split(',').map((s) => s.trim()).filter(Boolean);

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

function toCell(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Timestamp) return v.toDate();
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
      out[`${key}.lat`] = val.latitude;
      out[`${key}.lon`] = val.longitude;
    } else if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Timestamp) && !(val instanceof DocumentReference)) {
      flatten(val, key, out);
    } else {
      out[key] = toCell(val);
    }
  }
  return out;
}

const wb = new ExcelJS.Workbook();
wb.creator = 'AstroNode export';
const summary = wb.addWorksheet('Özet');
summary.columns = [{ header: 'Koleksiyon', key: 'c', width: 26 }, { header: 'Kayıt sayısı', key: 'n', width: 14 }, { header: 'Sütun sayısı', key: 'k', width: 14 }];

const collections = (await db.listCollections()).map((c) => c.id)
  .filter((id) => !SKIP_COLLECTIONS.has(id) && (!ONLY || ONLY.includes(id)))
  .sort();

for (const name of collections) {
  const snap = await db.collection(name).get();
  const idCol = !FULL && name === 'users' ? 'user (takma kimlik)' : 'id';
  const rows = snap.docs.map((d) => ({ [idCol]: !FULL && name === 'users' ? pseudo(d.id) : d.id, ...flatten(d.data()) }));
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const ws = wb.addWorksheet(name.slice(0, 31));
  ws.columns = cols.map((c) => ({ header: c, key: c, width: Math.min(40, Math.max(10, c.length + 2)) }));
  ws.addRows(rows);
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (cols.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  cols.forEach((c, i) => { if (rows.some((r) => r[c] instanceof Date)) ws.getColumn(i + 1).numFmt = 'yyyy-mm-dd hh:mm:ss'; });
  summary.addRow({ c: name, n: rows.length, k: cols.length });
  console.log(`${name}: ${rows.length} kayıt, ${cols.length} sütun`);
}

summary.addRow({});
summary.addRow({ c: 'Mod', n: FULL ? 'tam (kişisel veri dahil)' : 'anonim' });
summary.addRow({ c: 'Tarih (UTC)', n: new Date().toISOString() });
summary.getRow(1).font = { bold: true };

await wb.xlsx.writeFile(OUT);
console.log(`\nYazıldı: ${OUT}${FULL ? '  (UYARI: kişisel veriler içerir)' : ''}`);
process.exit(0);

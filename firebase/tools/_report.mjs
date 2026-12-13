// Ölçümlerden okunur bir HTML rapor üretir: harita, grafikler ve Türkçe "veri ne anlatıyor" metni.
// Şablon: tools/report/report.html  (veri __REPORT_DATA__ yerine gömülür; dosya tek başına açılır)
import { readFileSync } from 'node:fs';
import { TIERS, tierOf, bortleFromMpsas, median, findRegion } from './_export-meta.mjs';

const fmt = (n, d = 2) => n == null ? '—' : n.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const trDate = (d) => d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Istanbul' });
const MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const MIN_GROUP = 3; // bir il/grup için yorum yapmadan önce gereken en az ölçüm

/**
 * @param {Array<object>} measurements  Firestore belgeleri (data() + id), ham hâliyle
 * @param {Map<string, object>} sessions session id → belge verisi
 * @param {{anonymous:boolean}} opts
 */
export function buildReport(measurements, sessions, { anonymous }) {
  const all = measurements.filter((m) => typeof m.sqm_value === 'number' && m.location && m.timestamp);
  const tests = all.filter((m) => m.is_test === true);
  const real = all.filter((m) => m.is_test !== true);

  // Anonim modda konum ~100 m'ye yuvarlanır (bir gözlemcinin evi tam nokta olarak görünmesin).
  const round = (x) => (anonymous ? Math.round(x * 1000) / 1000 : x);
  const points = real.map((m) => {
    const lat = m.location.latitude, lon = m.location.longitude;
    const region = findRegion(lat, lon);
    const bortle = Number.isInteger(m.bortle_class) ? m.bortle_class : bortleFromMpsas(m.sqm_value);
    const t = m.timestamp.toDate();
    return {
      lat: round(lat), lon: round(lon), v: m.sqm_value, b: bortle, k: tierOf(bortle).id,
      t: t.toISOString(), il: region?.admin1 ?? null, ilce: region?.admin2 ?? null,
      cloud: m.weather?.cloud_cover ?? null, moon: m.moon?.illumination ?? null,
      s: m.session_id ? (sessions.get(m.session_id)?.name || m.session_name || null) : null,
      sid: m.session_id || null, o: m.observer_uid || m.device_id || null,
    };
  });
  points.sort((a, b) => b.k - a.k); // haritada karanlık noktalar üstte çizilsin

  const vals = points.map((p) => p.v);
  const times = points.map((p) => new Date(p.t)).sort((a, b) => a - b);
  const observers = new Set(points.map((p) => p.o).filter(Boolean));
  const sessionIds = new Set(points.map((p) => p.sid).filter(Boolean));
  const med = median(vals);

  // Karanlık sınıfı dağılımı
  const tierCounts = TIERS.map((t) => ({ ...t, n: points.filter((p) => p.k === t.id).length }));

  // İl tablosu
  const byProvince = new Map();
  for (const p of points) {
    const key = p.il || (p.lat > 35.7 && p.lat < 42.3 && p.lon > 25.5 && p.lon < 45 ? 'Bilinmiyor' : 'Türkiye dışı');
    if (!byProvince.has(key)) byProvince.set(key, []);
    byProvince.get(key).push(p);
  }
  const provinces = [...byProvince].map(([name, ps]) => {
    const m = median(ps.map((p) => p.v));
    return { name, n: ps.length, median: m, best: Math.max(...ps.map((p) => p.v)), tier: tierOf(bortleFromMpsas(m)).id,
      districts: new Set(ps.map((p) => p.ilce).filter(Boolean)).size };
  }).sort((a, b) => b.n - a.n);

  // Aylık seri (TR saatine göre ay)
  const byMonth = new Map();
  for (const p of points) {
    const d = new Date(new Date(p.t).getTime() + 3 * 3600e3);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(p.v);
  }
  const monthKeys = [...byMonth.keys()].sort();
  const months = [];
  if (monthKeys.length) {
    // Aradaki boş aylar da gösterilsin (0 ölçüm), yoksa zaman ekseni yanıltır.
    let [y, mo] = monthKeys[0].split('-').map(Number);
    const [ey, em] = monthKeys.at(-1).split('-').map(Number);
    while (y < ey || (y === ey && mo <= em)) {
      const key = `${y}-${String(mo).padStart(2, '0')}`;
      const vs = byMonth.get(key) || [];
      months.push({ key, label: `${MONTHS[mo - 1]} ${String(y).slice(2)}`, n: vs.length, median: median(vs) });
      if (++mo > 12) { mo = 1; y++; }
    }
  }

  // Ay ışığının etkisi
  const moonBuckets = [[0, 25, 'Yeni aya yakın (%0–25)'], [25, 50, '%25–50'], [50, 75, '%50–75'], [75, 101, 'Dolunaya yakın (%75–100)']]
    .map(([lo, hi, label]) => {
      const vs = points.filter((p) => p.moon != null && p.moon >= lo && p.moon < hi).map((p) => p.v);
      return { label, n: vs.length, median: median(vs) };
    });

  // Etkinlik tablosu
  const bySession = new Map();
  for (const p of points) if (p.sid) { if (!bySession.has(p.sid)) bySession.set(p.sid, []); bySession.get(p.sid).push(p); }
  const sessionRows = [...bySession].map(([sid, ps]) => {
    const s = sessions.get(sid) || {};
    const m = median(ps.map((p) => p.v));
    const first = ps.map((p) => p.t).sort()[0];
    return { name: s.name || ps[0].s || '(adsız etkinlik)', date: first, n: ps.length,
      observers: new Set(ps.map((p) => p.o)).size, median: m, best: Math.max(...ps.map((p) => p.v)),
      tier: tierOf(bortleFromMpsas(m)).id, il: ps[0].il };
  }).sort((a, b) => b.date.localeCompare(a.date));

  const insights = buildInsights({ points, tests, med, tierCounts, provinces, months, moonBuckets, observers, times });

  return {
    generatedAt: new Date().toISOString(), anonymous,
    summary: {
      n: points.length, observers: observers.size, sessions: sessionIds.size,
      provinces: provinces.filter((p) => p.name !== 'Bilinmiyor' && p.name !== 'Türkiye dışı').length,
      median: med, best: vals.length ? Math.max(...vals) : null,
      from: times[0]?.toISOString() ?? null, to: times.at(-1)?.toISOString() ?? null, tests: tests.length,
    },
    tiers: tierCounts, provinces, months, moonBuckets, sessions: sessionRows, insights,
    points: points.map((p) => [p.lat, p.lon, p.v, p.b, p.k, p.t, p.il, p.ilce, p.cloud, p.moon, p.s]),
  };
}

function buildInsights({ points, tests, med, tierCounts, provinces, months, moonBuckets, observers, times }) {
  const out = [];
  const n = points.length;
  if (!n) return ['Henüz analiz edilebilecek (test olmayan) ölçüm yok.'];

  out.push(`Toplam **${n.toLocaleString('tr-TR')} ölçüm**, **${observers.size} gözlemci** tarafından ` +
    `**${trDate(times[0])} – ${trDate(times.at(-1))}** arasında yapıldı.`);

  const t = tierOf(bortleFromMpsas(med));
  out.push(`Ölçümlerin ortanca değeri **${fmt(med)} mpsas**. Yani tipik bir ölçüm **“${t.name}”** (Bortle ${t.bortle}) ` +
    `karanlığında bir gökyüzünü gösteriyor. ${t.desc}`);

  const dark = tierCounts[0].n + tierCounts[1].n;
  const bright = tierCounts[3].n + tierCounts[4].n;
  out.push(`Gerçekten karanlık (Bortle 1–4) yerlerde yapılan ölçümlerin oranı **%${pct(dark, n)}**; ` +
    `şehir ışığının belirgin olduğu (Bortle 6–9) yerlerde yapılanların oranı **%${pct(bright, n)}**.`);

  const ranked = provinces.filter((p) => p.n >= MIN_GROUP && p.name !== 'Bilinmiyor' && p.name !== 'Türkiye dışı')
    .sort((a, b) => b.median - a.median);
  if (ranked.length >= 2) {
    const a = ranked[0], z = ranked.at(-1);
    out.push(`En az ${MIN_GROUP} ölçümü olan iller arasında en karanlık gökyüzü **${a.name}** (ortanca ${fmt(a.median)} mpsas, ${a.n} ölçüm), ` +
      `en aydınlık **${z.name}** (ortanca ${fmt(z.median)} mpsas, ${z.n} ölçüm). Aradaki ${fmt(a.median - z.median)} mpsas fark, ` +
      `en aydınlık ildeki ölçüm noktalarında gökyüzünün yaklaşık **${fmt(10 ** (0.4 * (a.median - z.median)), 1)} kat daha parlak** olduğu anlamına geliyor.`);
  }

  const best = points.reduce((a, b) => (b.v > a.v ? b : a));
  out.push(`Tek tek ölçümler içinde en karanlığı **${fmt(best.v)} mpsas**` +
    `${best.il ? ` (${[best.ilce, best.il].filter(Boolean).join(', ')})` : ''}, ${trDate(new Date(best.t))}.`);

  const lo = moonBuckets[0], hi = moonBuckets[3];
  if (lo.n >= 5 && hi.n >= 5) {
    const diff = lo.median - hi.median;
    out.push(diff > 0.3
      ? `**Ay ışığı ölçümleri belirgin şekilde etkiliyor:** yeni aya yakın gecelerde ortanca ${fmt(lo.median)}, dolunaya yakın gecelerde ${fmt(hi.median)} mpsas. ` +
        `Yerleri karşılaştırırken aynı Ay evresindeki ölçümleri karşılaştırmak daha doğru olur.`
      : `Ay evresine göre büyük bir fark görünmüyor (yeni aya yakın: ${fmt(lo.median)}, dolunaya yakın: ${fmt(hi.median)} mpsas).`);
  }

  const clear = points.filter((p) => p.cloud != null && p.cloud < 20).map((p) => p.v);
  const cloudy = points.filter((p) => p.cloud != null && p.cloud > 60).map((p) => p.v);
  if (clear.length >= 5 && cloudy.length >= 5) {
    const c = median(clear), d = median(cloudy);
    out.push(`Açık havada (bulut < %20) ortanca ${fmt(c)}, bulutlu havada (bulut > %60) ${fmt(d)} mpsas. ` +
      (c - d > 0.3 ? 'Bulutlar şehir ışığını geri yansıttığı için bulutlu gecelerde gökyüzü daha aydınlık ölçülüyor.' : 'Bulutluluğun etkisi bu veride küçük.'));
  }

  const busiest = [...months].sort((a, b) => b.n - a.n)[0];
  if (months.length >= 2) out.push(`En yoğun ay: **${busiest.label}** (${busiest.n} ölçüm).`);

  const unknown = provinces.filter((p) => p.name === 'Bilinmiyor' || p.name === 'Türkiye dışı').reduce((s, p) => s + p.n, 0);
  const notes = [];
  if (tests.length) notes.push(`analize katılmayan test ölçümü sayısı ${tests.length}`);
  if (unknown) notes.push(`il bilgisi olmayan ya da Türkiye dışındaki ölçüm sayısı ${unknown}`);
  const noWeather = points.filter((p) => p.cloud == null).length;
  if (noWeather) notes.push(`hava durumu bilgisi olmayan ölçüm oranı %${pct(noWeather, n)}`);
  if (notes.length) out.push(`Veri notu: ${notes.join('; ')}.`);

  out.push('Dikkat: ölçüm yerleri gönüllülerin gittiği yerler; rastgele seçilmedi. İl karşılaştırmaları ilin tamamını değil, ' +
    'ölçüm yapılan noktaları yansıtır. Az ölçümlü illerde sonuçlar tek bir gecenin koşullarına bağlı olabilir.');
  return out;
}

export function renderReportHtml(data) {
  const tpl = readFileSync(new URL('./report/report.html', import.meta.url), 'utf8');
  const json = JSON.stringify({ ...data, tierDefs: TIERS })
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return tpl.replace('/*__REPORT_DATA__*/null', () => json);
}

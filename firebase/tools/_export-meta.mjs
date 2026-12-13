// Dışa aktarım için ortak tanımlar: Türkçe sayfa/sütun adları, karanlık sınıfları, il/ilçe bulma.
import { findRegion } from '../functions/src/regions.js';

export { findRegion };

/** Türkiye 2016'dan beri yıl boyu UTC+3. Excel'de saatler okunur olsun diye yerel saate çevrilir. */
export const TR_OFFSET_MS = 3 * 3600 * 1000;
export const toTrDate = (d) => (d instanceof Date ? new Date(d.getTime() + TR_OFFSET_MS) : d);

export const SHEET_NAMES = {
  measurements: 'Ölçümler',
  sessions: 'Etkinlikler',
  users: 'Kullanıcılar',
  organizations: 'Organizasyonlar',
  organization_requests: 'Organizasyon başvuruları',
  region_stats: 'Bölge istatistikleri',
  sky_cells: 'Gökyüzü hücreleri (5 km)',
  news: 'Haberler',
  feed_sources: 'Haber kaynakları',
  reports: 'İçerik bildirimleri',
};
// Önce okunması gereken sayfalar başta; geri kalanlar alfabetik.
export const SHEET_ORDER = ['measurements', 'sessions', 'region_stats', 'users', 'organizations'];

/** Bilinen alanlar için okunur sütun başlığı. Ham alan adı başlık hücresinin notunda kalır. */
export const COLUMN_LABELS = {
  id: 'Kayıt no',
  timestamp: 'Ölçüm zamanı (TR saati)',
  sqm_value: 'Gökyüzü parlaklığı (mpsas)',
  bortle_class: 'Bortle sınıfı (1–9)',
  _tier: 'Karanlık sınıfı',
  _province: 'İl',
  _district: 'İlçe',
  'location.lat': 'Enlem',
  'location.lon': 'Boylam',
  altitude: 'Rakım (m)',
  session_id: 'Etkinlik no',
  session_name: 'Etkinlik adı',
  observer_uid: 'Gözlemci (takma kimlik)',
  device_id: 'Cihaz (takma kimlik)',
  observer_name: 'Gözlemci adı',
  is_test: 'Test ölçümü mü?',
  note: 'Not',
  sqm_temperature: 'Cihaz sıcaklığı (°C)',
  app_version: 'Uygulama sürümü',
  geohash: 'Geohash',
  created_at: 'Kayıt zamanı (TR saati)',
  'weather.temperature': 'Hava sıcaklığı (°C)',
  'weather.humidity': 'Nem (%)',
  'weather.cloud_cover': 'Bulutluluk (%)',
  'weather.wind_speed': 'Rüzgâr (km/sa)',
  'weather.visibility': 'Görüş mesafesi',
  'moon.phase': 'Ay evresi',
  'moon.illumination': 'Ay aydınlanması (%)',
  'moon.emoji': 'Ay',
  'observing.score': 'Gözlem puanı',
  'observing.rating': 'Gözlem değerlendirmesi',
  'observing.is_daytime': 'Gündüz mü?',
  'observing.time': 'Gözlem saati',
  'orientation.azimuth': 'Yön / azimut (°)',
  'orientation.pitch': 'Eğim (°)',
  'orientation.roll': 'Yuvarlanma (°)',
  'orientation.enabled': 'Yön sensörü açık mı?',
  name: 'Ad',
  description: 'Açıklama',
  date: 'Tarih',
  status: 'Durum',
  type: 'Tür',
  participant_count: 'Katılımcı sayısı',
  participant_ids: 'Katılımcılar (takma kimlik)',
  created_by: 'Oluşturan (takma kimlik)',
  measurement_count: 'Ölçüm sayısı',
  best_mpsas: 'En iyi mpsas',
  mpsas_sum: 'mpsas toplamı',
  ended_at: 'Bitiş zamanı (TR saati)',
  role: 'Rol',
  total_measurements: 'Toplam ölçüm',
  total_sessions: 'Toplam etkinlik',
  last_active_at: 'Son etkinlik (TR saati)',
  city: 'Şehir',
  title: 'Başlık',
  link: 'Bağlantı',
  published_at: 'Yayın zamanı (TR saati)',
};

/** Bazı alanların İngilizce değerlerinin Türkçesi (Excel'de okunur olsun diye) */
export const VALUE_LABELS = {
  status: { active: 'Devam ediyor', completed: 'Tamamlandı', cancelled: 'İptal edildi', pending: 'Bekliyor', approved: 'Onaylandı', rejected: 'Reddedildi', open: 'Açık' },
  type: { public: 'Herkese açık', private: 'Özel', invite_only: 'Davetli' },
  role: { observer: 'Gözlemci', organizer: 'Organizatör', admin: 'Yönetici', super_admin: 'Süper yönetici' },
};

/**
 * 5 karanlık sınıfı (uygulamadaki Bortle eşiklerinden gruplanmış; BortleScale.kt ile aynı).
 * Renk: tek tonlu mavi sıra — ne kadar koyu, gökyüzü o kadar karanlık. (Açık uç beyaza karşı ≥2:1.)
 */
export const TIERS = [
  { id: 1, name: 'Çok karanlık', bortle: '1–2', range: '≥ 21,89', color: '#0e3d7e', desc: 'Samanyolu ayrıntılı görünür, ışık kirliliği neredeyse yok.' },
  { id: 2, name: 'Kırsal', bortle: '3–4', range: '20,49 – 21,89', color: '#1757ac', desc: 'Samanyolu belirgin; ufukta kasabaların ışık kubbeleri.' },
  { id: 3, name: 'Banliyö', bortle: '5', range: '19,50 – 20,49', color: '#2370cd', desc: 'Samanyolu soluk, ufka yakın kısmı kaybolur.' },
  { id: 4, name: 'Parlak banliyö / şehir kenarı', bortle: '6–7', range: '18,38 – 19,50', color: '#519ced', desc: 'Samanyolu görünmez ya da çok zor; gökyüzü grimsi.' },
  { id: 5, name: 'Şehir', bortle: '8–9', range: '< 18,38', color: '#84b9f3', desc: 'Sadece parlak yıldızlar, Ay ve gezegenler görünür.' },
];

/** BortleScale.toBortleClass ile aynı eşikler */
export function bortleFromMpsas(m) {
  if (m >= 21.99) return 1; if (m >= 21.89) return 2; if (m >= 21.69) return 3; if (m >= 20.49) return 4;
  if (m >= 19.5) return 5; if (m >= 18.94) return 6; if (m >= 18.38) return 7; if (m >= 17.8) return 8; return 9;
}
export function tierOf(bortle) {
  if (bortle <= 2) return TIERS[0]; if (bortle <= 4) return TIERS[1]; if (bortle === 5) return TIERS[2];
  if (bortle <= 7) return TIERS[3]; return TIERS[4];
}

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

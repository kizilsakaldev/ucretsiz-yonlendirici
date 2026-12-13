import fs from 'node:fs';
import path from 'node:path';
import { opencodeAnahtarOku, saglayiciAdresi } from './opencode.mjs';

export const VARSAYILAN_AYARLAR = {
  sunucu: {
    host: '127.0.0.1',
    port: 43100,
    maxIstekBoyutuBayt: 10 * 1024 * 1024,
  },
  zamanAsimi: {
    ttftMs: 45_000,
    akisBostaMs: 90_000,
    toplamIstekMs: 180_000,
  },
  soguma: {
    baslangicMs: 15_000,
    maksimumMs: 300_000,
    yapilandirmaHatasiMs: 600_000,
    maxRetryAfterMs: 3_600_000,
  },
  tukenmeRetryAfterSn: 120,
  logDosyasi: null,
  konsolLog: true,
};

/**
 * URL sonundaki fazla eğik çizgileri temizler.
 * @param {string} url
 * @returns {string}
 */
export function baseUrlTemizle(url) {
  return String(url).trim().replace(/\/+$/, '');
}

/**
 * Bir hedef için benzersiz soğuma/istatistik anahtarı üretir.
 * Aynı sağlayıcı+model farklı sanal modellerde geçse bile soğuma durumunu paylaşır.
 * @param {{ saglayici: string, model: string, baseURL: string }} hedef
 * @returns {string}
 */
export function hedefAnahtari(hedef) {
  return `${hedef.saglayici}::${hedef.model}::${baseUrlTemizle(hedef.baseURL)}`;
}

/**
 * Konsol ve log çıktıları için kısa hedef etiketi döndürür.
 * @param {{ saglayici: string, model: string, etiket?: string }} hedef
 * @returns {string}
 */
export function hedefEtiketi(hedef) {
  if (hedef.etiket && String(hedef.etiket).trim()) {
    return String(hedef.etiket).trim();
  }
  return `${hedef.saglayici}/${hedef.model}`;
}

/**
 * Pozitif sayı kontrolü.
 * @param {unknown} deger
 * @param {number} varsayilan
 * @param {string} alanAdi
 * @returns {number}
 */
function pozitifSayi(deger, varsayilan, alanAdi) {
  if (deger === undefined || deger === null) return varsayilan;
  const n = Number(deger);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Geçersiz yapılandırma alanı "${alanAdi}": pozitif bir sayı bekleniyor.`);
  }
  return n;
}

/**
 * Yapılandırma nesnesini doğrular ve varsayılanlarla birleştirir.
 * @param {Record<string, any>} ham
 * @param {string} [tabanDizin]
 * @returns {Record<string, any>}
 */
export function yapilandirmaDogrula(ham, tabanDizin = process.cwd(), ekler = {}) {
  const adresBul = ekler.saglayiciAdresi || ((id) => saglayiciAdresi(id));
  if (!ham || typeof ham !== 'object' || Array.isArray(ham)) {
    throw new Error('Yapılandırma geçerli bir JSON nesnesi olmalıdır.');
  }

  const sunucuHam = ham.sunucu || {};
  const zamanHam = ham.zamanAsimi || {};
  const sogumaHam = ham.soguma || {};

  const port = sunucuHam.port === 0
    ? 0
    : pozitifSayi(sunucuHam.port, VARSAYILAN_AYARLAR.sunucu.port, 'sunucu.port');

  if (port !== 0 && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error(`Geçersiz port: ${port}`);
  }

  const host = typeof sunucuHam.host === 'string' && sunucuHam.host.trim()
    ? sunucuHam.host.trim()
    : VARSAYILAN_AYARLAR.sunucu.host;

  const sanalModellerHam = ham.modeller || ham.sanalModeller;
  if (!sanalModellerHam || typeof sanalModellerHam !== 'object' || Array.isArray(sanalModellerHam)) {
    throw new Error('Yapılandırmada en az bir sanal model içeren "modeller" nesnesi bulunmalıdır.');
  }

  const modelAdlari = Object.keys(sanalModellerHam);
  if (modelAdlari.length === 0) {
    throw new Error('"modeller" nesnesi boş olamaz.');
  }

  const modeller = {};

  for (const sanalAd of modelAdlari) {
    const tanim = sanalModellerHam[sanalAd];
    const hedefListesi = Array.isArray(tanim) ? tanim : tanim?.hedefler;

    if (!Array.isArray(hedefListesi)) {
      throw new Error(`Sanal model "${sanalAd}" için "hedefler" bir dizi olmalıdır.`);
    }

    const hedefler = hedefListesi.map((h, indeks) => {
      const konum = `modeller.${sanalAd}.hedefler[${indeks}]`;
      if (!h || typeof h !== 'object') {
        throw new Error(`${konum} bir nesne olmalıdır.`);
      }
      const opencodeSaglayici = typeof h.opencodeSaglayici === 'string' && h.opencodeSaglayici.trim()
        ? h.opencodeSaglayici.trim()
        : null;
      if (h.opencodeSaglayici !== undefined && h.opencodeSaglayici !== null && !opencodeSaglayici) {
        throw new Error(`${konum}.opencodeSaglayici boş olmayan bir metin olmalıdır.`);
      }
      if ((!h.saglayici || typeof h.saglayici !== 'string' || !h.saglayici.trim()) && !opencodeSaglayici) {
        throw new Error(`${konum}.saglayici boş olamaz.`);
      }
      if ((!h.baseURL || typeof h.baseURL !== 'string' || !h.baseURL.trim()) && opencodeSaglayici) {
        const bulunan = adresBul(opencodeSaglayici);
        if (bulunan) h = { ...h, baseURL: bulunan };
      }
      if (!h.baseURL || typeof h.baseURL !== 'string' || !h.baseURL.trim()) {
        throw new Error(
          opencodeSaglayici
            ? `${konum}: OpenCode sağlayıcısı "${opencodeSaglayici}" için adres bulunamadı; "baseURL" yazın.`
            : `${konum}.baseURL boş olamaz.`
        );
      }
      let parsedUrl;
      try {
        parsedUrl = new URL(h.baseURL);
      } catch {
        throw new Error(`${konum}.baseURL geçerli bir URL değil: "${h.baseURL}"`);
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error(`${konum}.baseURL yalnızca http veya https olabilir.`);
      }
      if (!h.model || typeof h.model !== 'string' || !h.model.trim()) {
        throw new Error(`${konum}.model boş olamaz.`);
      }
      if (h.apiKey !== undefined) {
        throw new Error(
          `${konum}: Güvenlik gereği ham "apiKey" alanı desteklenmez; yalnızca ortam değişkeni adı olarak "apiKeyEnv" kullanın.`
        );
      }
      if (h.apiKeyEnv !== undefined && h.apiKeyEnv !== null && typeof h.apiKeyEnv !== 'string') {
        throw new Error(`${konum}.apiKeyEnv bir metin (ortam değişkeni adı) olmalıdır.`);
      }

      const ekstraBasliklar = {};
      if (h.ekstraBasliklar !== undefined && h.ekstraBasliklar !== null) {
        if (typeof h.ekstraBasliklar !== 'object' || Array.isArray(h.ekstraBasliklar)) {
          throw new Error(`${konum}.ekstraBasliklar bir nesne olmalıdır.`);
        }
        for (const [k, v] of Object.entries(h.ekstraBasliklar)) {
          if (typeof v === 'string') {
            ekstraBasliklar[k] = v;
          }
        }
      }

      const maxBaglam = h.maxBaglam !== undefined && h.maxBaglam !== null
        ? pozitifSayi(h.maxBaglam, 0, `${konum}.maxBaglam`)
        : null;

      const ttftMs = h.ttftMs !== undefined && h.ttftMs !== null
        ? pozitifSayi(h.ttftMs, VARSAYILAN_AYARLAR.zamanAsimi.ttftMs, `${konum}.ttftMs`)
        : null;

      const temizBaseUrl = baseUrlTemizle(h.baseURL);
      const hedef = {
        saglayici: (typeof h.saglayici === 'string' && h.saglayici.trim()) || opencodeSaglayici,
        baseURL: temizBaseUrl,
        apiKeyEnv: h.apiKeyEnv ? h.apiKeyEnv.trim() : null,
        opencodeSaglayici,
        model: h.model.trim(),
        ekstraBasliklar,
        maxBaglam,
        ttftMs,
        etiket: typeof h.etiket === 'string' && h.etiket.trim() ? h.etiket.trim() : null,
        // true: bu hedefi yönlendirici değil OpenCode'un kendisi çalıştırır (devir eklentisi ile).
        dogrudan: h.dogrudan === true,
      };
      hedef.anahtar = hedefAnahtari(hedef);
      return hedef;
    });

    modeller[sanalAd] = {
      ad: sanalAd,
      aciklama: typeof tanim?.aciklama === 'string' ? tanim.aciklama : '',
      hedefler,
    };
  }

  let logDosyasi = VARSAYILAN_AYARLAR.logDosyasi;
  if (typeof ham.logDosyasi === 'string' && ham.logDosyasi.trim()) {
    logDosyasi = path.isAbsolute(ham.logDosyasi.trim())
      ? ham.logDosyasi.trim()
      : path.resolve(tabanDizin, ham.logDosyasi.trim());
  }

  return {
    sunucu: {
      host,
      port,
      maxIstekBoyutuBayt: pozitifSayi(
        sunucuHam.maxIstekBoyutuBayt,
        VARSAYILAN_AYARLAR.sunucu.maxIstekBoyutuBayt,
        'sunucu.maxIstekBoyutuBayt'
      ),
    },
    zamanAsimi: {
      ttftMs: pozitifSayi(zamanHam.ttftMs, VARSAYILAN_AYARLAR.zamanAsimi.ttftMs, 'zamanAsimi.ttftMs'),
      akisBostaMs: pozitifSayi(
        zamanHam.akisBostaMs,
        VARSAYILAN_AYARLAR.zamanAsimi.akisBostaMs,
        'zamanAsimi.akisBostaMs'
      ),
      toplamIstekMs: pozitifSayi(
        zamanHam.toplamIstekMs,
        VARSAYILAN_AYARLAR.zamanAsimi.toplamIstekMs,
        'zamanAsimi.toplamIstekMs'
      ),
    },
    soguma: (() => {
      const baslangicMs = pozitifSayi(
        sogumaHam.baslangicMs,
        VARSAYILAN_AYARLAR.soguma.baslangicMs,
        'soguma.baslangicMs'
      );
      const maksimumMs = Math.max(
        baslangicMs,
        pozitifSayi(sogumaHam.maksimumMs, VARSAYILAN_AYARLAR.soguma.maksimumMs, 'soguma.maksimumMs')
      );
      return {
        baslangicMs,
        maksimumMs,
        yapilandirmaHatasiMs: pozitifSayi(
          sogumaHam.yapilandirmaHatasiMs,
          VARSAYILAN_AYARLAR.soguma.yapilandirmaHatasiMs,
          'soguma.yapilandirmaHatasiMs'
        ),
        maxRetryAfterMs: pozitifSayi(
          sogumaHam.maxRetryAfterMs,
          VARSAYILAN_AYARLAR.soguma.maxRetryAfterMs,
          'soguma.maxRetryAfterMs'
        ),
      };
    })(),
    tukenmeRetryAfterSn: pozitifSayi(
      ham.tukenmeRetryAfterSn,
      VARSAYILAN_AYARLAR.tukenmeRetryAfterSn,
      'tukenmeRetryAfterSn'
    ),
    logDosyasi,
    konsolLog: ham.konsolLog !== undefined ? Boolean(ham.konsolLog) : VARSAYILAN_AYARLAR.konsolLog,
    modeller,
  };
}

/**
 * Dosyadan JSON yapılandırmasını okur ve doğrular.
 * @param {string} dosyaYolu
 * @returns {Record<string, any>}
 */
export function yapilandirmaYukle(dosyaYolu) {
  const tamYol = path.resolve(dosyaYolu);
  let hamMetin;
  try {
    hamMetin = fs.readFileSync(tamYol, 'utf8');
  } catch (err) {
    throw new Error(`Yapılandırma dosyası okunamadı (${tamYol}): ${err.message}`);
  }
  let hamJson;
  try {
    hamJson = JSON.parse(hamMetin);
  } catch (err) {
    throw new Error(`Yapılandırma dosyası geçerli JSON değil (${tamYol}): ${err.message}`);
  }
  return yapilandirmaDogrula(hamJson, path.dirname(tamYol));
}

/**
 * Hedefin API anahtarını yalnızca ortam değişkeninden okur.
 * @param {{ apiKeyEnv: string | null }} hedef
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ gerekli: boolean, mevcut: boolean, anahtar: string | null }}
 */
export function apiAnahtariCoz(hedef, env = process.env, anahtarOkuyucu = opencodeAnahtarOku) {
  if (hedef.opencodeSaglayici && !hedef.apiKeyEnv) {
    const deger = anahtarOkuyucu(hedef.opencodeSaglayici, env);
    // Anahtarsız çalışan sağlayıcılar (ör. Kilo) için anahtar zorunlu değildir.
    return { gerekli: false, mevcut: true, anahtar: deger || null };
  }
  if (!hedef.apiKeyEnv) {
    return { gerekli: false, mevcut: true, anahtar: null };
  }
  const deger = env[hedef.apiKeyEnv];
  if (typeof deger === 'string' && deger.trim().length > 0) {
    return { gerekli: true, mevcut: true, anahtar: deger.trim() };
  }
  return { gerekli: true, mevcut: false, anahtar: null };
}

// OpenCode / OpenChamber'ın kendi kayıtlarından sağlayıcıları, anahtarları ve model kataloğunu okur.
// Anahtar değerleri yalnız istek anında sunucu içinde kullanılır; hiçbir yanıta, loga veya dosyaya yazılmaz.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Varsayılan OpenCode dosya yolları (ortam değişkenleriyle değiştirilebilir). */
export function opencodeYollari(env = process.env) {
  const ev = env.USERPROFILE || env.HOME || os.homedir();
  const xdgData = env.XDG_DATA_HOME || path.join(ev, '.local', 'share');
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(ev, '.config');
  const xdgCache = env.XDG_CACHE_HOME || path.join(ev, '.cache');
  return {
    auth: env.YONLENDIRICI_OPENCODE_AUTH || path.join(xdgData, 'opencode', 'auth.json'),
    configDizini: env.YONLENDIRICI_OPENCODE_CONFIG_DIR || path.join(xdgConfig, 'opencode'),
    katalog: env.YONLENDIRICI_OPENCODE_KATALOG || path.join(xdgCache, 'opencode', 'models.json'),
  };
}

/** JSONC (yorum ve sondaki virgül içeren JSON) ayrıştırır; dizelerin içine dokunmaz. */
export function jsoncAyristir(metin) {
  let cikti = '';
  let dizeIcinde = false;
  for (let i = 0; i < metin.length; i += 1) {
    const c = metin[i];
    if (dizeIcinde) {
      cikti += c;
      if (c === '\\') {
        cikti += metin[i + 1] ?? '';
        i += 1;
      } else if (c === '"') {
        dizeIcinde = false;
      }
      continue;
    }
    if (c === '"') {
      dizeIcinde = true;
      cikti += c;
    } else if (c === '/' && metin[i + 1] === '/') {
      while (i < metin.length && metin[i] !== '\n') i += 1;
      cikti += '\n';
    } else if (c === '/' && metin[i + 1] === '*') {
      const son = metin.indexOf('*/', i + 2);
      i = son === -1 ? metin.length : son + 1;
    } else {
      cikti += c;
    }
  }
  return JSON.parse(cikti.replace(/,(\s*[}\]])/g, '$1'));
}

function jsonOku(dosya, jsonc = false) {
  try {
    const metin = fs.readFileSync(dosya, 'utf8');
    return jsonc ? jsoncAyristir(metin) : JSON.parse(metin);
  } catch {
    return null;
  }
}

/** Önbellekli dosya okuyucu: dosya değişmedikçe yeniden ayrıştırmaz. */
function onbellekliOkuyucu(okuyucu) {
  let sonDamga = null;
  let sonDeger = null;
  return (dosya) => {
    let damga = null;
    try {
      const st = fs.statSync(dosya);
      damga = `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
    if (damga !== sonDamga) {
      sonDeger = okuyucu(dosya);
      sonDamga = damga;
    }
    return sonDeger;
  };
}

const authOku = onbellekliOkuyucu((d) => jsonOku(d));
const katalogOku = onbellekliOkuyucu((d) => jsonOku(d));

/**
 * OpenCode auth.json'dan bir sağlayıcının API anahtarını döndürür (yoksa null).
 * Değer çağırana verilir ve başka hiçbir yere yazılmaz.
 */
export function opencodeAnahtarOku(saglayiciId, env = process.env) {
  const auth = authOku(opencodeYollari(env).auth);
  const kayit = auth?.[saglayiciId];
  const anahtar = kayit && (kayit.key || kayit.apiKey || kayit.access);
  return typeof anahtar === 'string' && anahtar.trim() ? anahtar.trim() : null;
}

function ozelSaglayicilariOku(env) {
  const { configDizini } = opencodeYollari(env);
  const sonuc = {};
  for (const ad of ['opencode.json', 'opencode.jsonc', 'config.json']) {
    const cfg = jsonOku(path.join(configDizini, ad), true);
    if (!cfg) continue;
    for (const anahtar of ['provider', 'providers']) {
      for (const [id, tanim] of Object.entries(cfg[anahtar] || {})) {
        const ayar = tanim?.options || tanim?.settings || {};
        sonuc[id] = {
          ad: tanim?.name || id,
          baseURL: typeof ayar.baseURL === 'string' ? ayar.baseURL : null,
          modeller: tanim?.models || {},
          kaynak: ad,
        };
      }
    }
  }
  return sonuc;
}

function maliyetSifirMi(cost) {
  if (!cost || typeof cost !== 'object') return null;
  const giris = Number(cost.input ?? cost.prompt);
  const cikis = Number(cost.output ?? cost.completion);
  if (Number.isNaN(giris) || Number.isNaN(cikis)) return null;
  return giris === 0 && cikis === 0;
}

export function adiUcretsizMi(id) {
  return /(^|[:\-_/])free($|[:\-_/])/i.test(String(id));
}

function modelOzeti(id, m, { maliyeteGuven = true } = {}) {
  // Özel sağlayıcı dosyalarındaki "0" fiyatı çoğu zaman yer tutucudur; orada yalnız ad ve canlı fiyat geçerli.
  const hamSifir = maliyetSifirMi(m?.cost);
  const sifir = maliyeteGuven ? hamSifir : hamSifir === false ? false : null;
  const girdiler = m?.modalities?.input || m?.capabilities?.input || ['text'];
  const ciktilar = m?.modalities?.output || m?.capabilities?.output || ['text'];
  const arac = m?.tool_call ?? m?.capabilities?.tools ?? m?.toolCall ?? null;
  return {
    id: m?.modelID || m?.id || id,
    ad: m?.name || id,
    ucretsiz: sifir === true || adiUcretsizMi(id),
    maliyetBilinmiyor: sifir === null,
    aracCagirma: arac === null ? null : Boolean(arac),
    metinCikti: Array.isArray(ciktilar) ? ciktilar.includes('text') : true,
    gorselGirdi: Array.isArray(girdiler) ? girdiler.includes('image') : false,
    baglam: m?.limit?.context ?? null,
    cikti: m?.limit?.output ?? null,
  };
}

/**
 * Anahtarı kayıtlı (ya da anahtar gerektirmeyen özel) tüm sağlayıcıları, adresleri ve
 * katalogdaki modelleriyle birlikte döndürür. Anahtar değerleri döndürülmez.
 */
export function saglayicilariOku(env = process.env) {
  const yollar = opencodeYollari(env);
  const auth = authOku(yollar.auth) || {};
  const katalog = katalogOku(yollar.katalog) || {};
  const ozel = ozelSaglayicilariOku(env);
  const idler = new Set([...Object.keys(auth), ...Object.keys(ozel)]);
  const liste = [];
  for (const id of idler) {
    const k = katalog[id];
    const o = ozel[id];
    const baseURL = o?.baseURL || k?.api || null;
    const modeller = {};
    for (const [mid, m] of Object.entries(k?.models || {})) modeller[mid] = modelOzeti(mid, m);
    for (const [mid, m] of Object.entries(o?.modeller || {})) {
      const ozet = modelOzeti(mid, m, { maliyeteGuven: false });
      const onceki = modeller[ozet.id];
      modeller[ozet.id] = onceki
        ? { ...onceki, ...ozet, ucretsiz: onceki.ucretsiz || ozet.ucretsiz, aracCagirma: ozet.aracCagirma ?? onceki.aracCagirma }
        : ozet;
    }
    liste.push({
      id,
      ad: o?.ad || k?.name || id,
      baseURL,
      anahtarVar: Boolean(opencodeAnahtarOku(id, env)),
      kaynak: o ? `özel (${o.kaynak})` : k ? 'OpenCode kataloğu' : 'yalnız anahtar',
      ozel: Boolean(o),
      openaiUyumlu: Boolean(baseURL),
      modeller,
    });
  }
  liste.sort((a, b) => a.id.localeCompare(b.id));
  return liste;
}

/** Bir sağlayıcının adresini döndürür (yapılandırmada baseURL verilmediğinde kullanılır). */
export function saglayiciAdresi(saglayiciId, env = process.env) {
  return saglayicilariOku(env).find((s) => s.id === saglayiciId)?.baseURL || null;
}

/**
 * Sağlayıcının canlı /models listesini çeker. Anahtar yalnız istek başlığında kullanılır.
 * @returns {Promise<{ tamam: boolean, modeller?: Array<{id:string, ucretsiz:boolean|null}>, hata?: string }>}
 */
export async function canliModelleriCek(saglayici, env = process.env, { zamanAsimiMs = 10_000, fetchFn = fetch } = {}) {
  if (!saglayici.baseURL) return { tamam: false, hata: 'adres yok' };
  const anahtar = opencodeAnahtarOku(saglayici.id, env);
  const basliklar = { Accept: 'application/json' };
  if (anahtar) basliklar.Authorization = `Bearer ${anahtar}`;
  const kontrol = new AbortController();
  const zamanlayici = setTimeout(() => kontrol.abort(), zamanAsimiMs);
  try {
    const yanit = await fetchFn(`${saglayici.baseURL.replace(/\/+$/, '')}/models`, {
      headers: basliklar,
      signal: kontrol.signal,
    });
    if (!yanit.ok) return { tamam: false, hata: `HTTP ${yanit.status}` };
    const govde = await yanit.json();
    const veri = Array.isArray(govde?.data) ? govde.data : Array.isArray(govde) ? govde : [];
    const modeller = veri
      .filter((m) => m && typeof m.id === 'string')
      .map((m) => {
        const p = m.pricing || m.price || null;
        let ucretsiz = null;
        if (p && typeof p === 'object') {
          const giris = Number(p.prompt ?? p.input);
          const cikis = Number(p.completion ?? p.output);
          if (!Number.isNaN(giris) && !Number.isNaN(cikis)) ucretsiz = giris === 0 && cikis === 0;
        }
        if (adiUcretsizMi(m.id)) ucretsiz = true;
        return { id: m.id, ucretsiz, baglam: m.context_length ?? null };
      });
    return { tamam: true, modeller };
  } catch (err) {
    return { tamam: false, hata: err?.name === 'AbortError' ? 'zaman aşımı' : String(err?.message || err) };
  } finally {
    clearTimeout(zamanlayici);
  }
}

/**
 * Ücretsiz model listesi: katalog + (istenirse) canlı doğrulama.
 * Her satır: sağlayıcı, model, araç çağırma, bağlam, canlı durum.
 */
export async function ucretsizModelleriBul(env = process.env, { canli = false, fetchFn = fetch } = {}) {
  const saglayicilar = saglayicilariOku(env).filter((s) => (s.anahtarVar || s.ozel) && s.openaiUyumlu);
  const satirlar = [];
  const canliSonuclar = {};
  if (canli) {
    await Promise.all(
      saglayicilar.map(async (s) => {
        canliSonuclar[s.id] = await canliModelleriCek(s, env, { fetchFn });
      })
    );
  }
  for (const s of saglayicilar) {
    const canliSonuc = canliSonuclar[s.id];
    const canliIdler = canliSonuc?.tamam ? new Map(canliSonuc.modeller.map((m) => [m.id, m])) : null;
    const gorulen = new Set();
    for (const m of Object.values(s.modeller)) {
      if (!m.ucretsiz || !m.metinCikti) continue;
      gorulen.add(m.id);
      satirlar.push({
        saglayici: s.id,
        saglayiciAd: s.ad,
        model: m.id,
        ad: m.ad,
        aracCagirma: m.aracCagirma,
        baglam: m.baglam,
        canli: canliIdler ? canliIdler.has(m.id) : null,
        kaynak: 'katalog',
      });
    }
    if (canliIdler) {
      for (const m of canliIdler.values()) {
        if (m.ucretsiz !== true || gorulen.has(m.id)) continue;
        satirlar.push({
          saglayici: s.id,
          saglayiciAd: s.ad,
          model: m.id,
          ad: m.id,
          aracCagirma: null,
          baglam: m.baglam,
          canli: true,
          kaynak: 'canlı liste',
        });
      }
    }
  }
  const canliOzet = Object.fromEntries(
    Object.entries(canliSonuclar).map(([id, r]) => [id, r.tamam ? { tamam: true, adet: r.modeller.length } : { tamam: false, hata: r.hata }])
  );
  return { modeller: satirlar, canli: canli ? canliOzet : null };
}

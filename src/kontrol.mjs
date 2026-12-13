// Yerel kontrol arayüzü ve /api uç noktaları.
// Yalnız 127.0.0.1 / localhost üzerinden, yalnız arayüzün kendi sayfasından gelen değiştirme isteklerini kabul eder.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsoncAyristir, saglayicilariOku, ucretsizModelleriBul } from './opencode.mjs';
import { yapilandirmaDogrula } from './yapilandirma.mjs';

const ARAYUZ_DOSYASI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'arayuz', 'index.html');
/** OpenCode devir eklentisinin klasörü (OpenCode v2 `plugins` listesine bu yol yazılır). */
export const EKLENTI_KLASORU = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opencode-eklenti');
export const SAGLAYICI_KIMLIGI = 'yerel-yonlendirici';

const VARSAYILAN_ACIKLAMALAR = {
  lead: 'Lider (orkestratör). Büyük bağlamlı, araç çağırabilen en güçlü modeller.',
  'isci-kod': 'Kod yazan işçi. Kodlama ve hata ayıklamada iyi modeller.',
  'isci-hizli': 'Hızlı işçi. Küçük işler, keşif ve test için hızlı modeller.',
};

/** Yeni kurulum için boş zincirli varsayılan yapılandırma. */
export function varsayilanYapilandirma() {
  return {
    sunucu: { host: '127.0.0.1', port: 43100 },
    logDosyasi: './logs/istekler.jsonl',
    konsolLog: true,
    modeller: Object.fromEntries(
      Object.entries(VARSAYILAN_ACIKLAMALAR).map(([ad, aciklama]) => [ad, { aciklama, hedefler: [] }])
    ),
  };
}

function json(res, durum, veri) {
  const govde = JSON.stringify(veri);
  res.writeHead(durum, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(govde),
    'Cache-Control': 'no-store',
  });
  res.end(govde);
}

function govdeOku(req, sinir = 1_000_000) {
  return new Promise((resolve, reject) => {
    let metin = '';
    req.setEncoding('utf8');
    req.on('data', (p) => {
      metin += p;
      if (metin.length > sinir) reject(new Error('gövde çok büyük'));
    });
    req.on('end', () => {
      try {
        resolve(metin ? JSON.parse(metin) : {});
      } catch {
        reject(new Error('geçersiz JSON'));
      }
    });
    req.on('error', reject);
  });
}

function yerelHostMu(hostBasligi, port) {
  if (!hostBasligi) return false;
  const izinli = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  return izinli.includes(hostBasligi.toLowerCase());
}

function guvenliIstekMi(req, port) {
  // DNS rebinding'e karşı Host, CSRF'e karşı Origin ve özel başlık kontrolü.
  if (!yerelHostMu(req.headers.host, port)) return false;
  const origin = req.headers.origin;
  if (origin && !yerelHostMu(origin.replace(/^https?:\/\//i, ''), port)) return false;
  return req.headers['x-yonlendirici'] === 'arayuz';
}

/** Yönlendiricinin OpenCode sağlayıcı bloğunu üretir (v2 "providers" şeması). */
export function saglayiciBlogu(yapilandirma, adres) {
  const modeller = {};
  for (const [ad, tanim] of Object.entries(yapilandirma.modeller)) {
    const baglamlar = tanim.hedefler.map((h) => h.maxBaglam).filter(Boolean);
    modeller[ad] = {
      modelID: ad,
      // Açıklamanın ilk cümlesi model adına girer; lider hangi zincirin ne işe yaradığını adından anlar.
      name: tanim.aciklama
        ? `${ad} · ${tanim.aciklama.split(/[.\n]/)[0].trim().slice(0, 70)} (ücretsiz zincir)`
        : `${ad} (ücretsiz zincir)`,
      limit: { context: baglamlar.length ? Math.min(...baglamlar) : 128000, output: 32768 },
      capabilities: { tools: true, input: ['text'], output: ['text'] },
      cost: { input: 0, output: 0 },
    };
  }
  return {
    name: 'Ücretsiz Yönlendirici',
    package: 'aisdk:@ai-sdk/openai-compatible',
    settings: { baseURL: `${adres}/v1`, apiKey: 'yerel-yonlendirici' },
    models: modeller,
  };
}

/** Bir opencode.json dosyasına yönlendirici sağlayıcısını ekler; önceki dosyanın yedeğini alır. */
export function opencodeDosyasinaBagla(dosya, blok, eklentiYolu = null) {
  let mevcut = { $schema: 'https://opencode.ai/config.json' };
  if (fs.existsSync(dosya)) {
    const metin = fs.readFileSync(dosya, 'utf8');
    mevcut = jsoncAyristir(metin);
    fs.writeFileSync(`${dosya}.yonlendirici-yedek`, metin);
  }
  // Eski şema ("provider") kullanılıyorsa onu, yoksa v2 "providers" anahtarını kullan.
  const anahtar = mevcut.provider && !mevcut.providers ? 'provider' : 'providers';
  if (anahtar === 'provider') {
    mevcut.provider = mevcut.provider || {};
    mevcut.provider[SAGLAYICI_KIMLIGI] = {
      name: blok.name,
      npm: '@ai-sdk/openai-compatible',
      options: { baseURL: blok.settings.baseURL, apiKey: blok.settings.apiKey },
      models: Object.fromEntries(
        Object.entries(blok.models).map(([id, m]) => [id, { name: m.name, limit: m.limit, tool_call: true, cost: m.cost }])
      ),
    };
  } else {
    mevcut.providers = mevcut.providers || {};
    mevcut.providers[SAGLAYICI_KIMLIGI] = blok;
  }
  // Devir eklentisi: zincirde sıra OpenCode'un kendi çalıştırması gereken modele (ör. OpenCode Zen) gelince
  // oturumu o modele geçirir. OpenCode v2 `plugins`, eski şema `plugin` listesini kullanır.
  if (eklentiYolu) {
    const liste = anahtar === 'provider' ? 'plugin' : 'plugins';
    const mevcutListe = Array.isArray(mevcut[liste]) ? mevcut[liste] : [];
    if (!mevcutListe.includes(eklentiYolu)) mevcut[liste] = [...mevcutListe, eklentiYolu];
  }
  fs.mkdirSync(path.dirname(dosya), { recursive: true });
  fs.writeFileSync(dosya, `${JSON.stringify(mevcut, null, 2)}\n`);
  return { dosya, sema: anahtar };
}

/**
 * /api isteklerini ve arayüz sayfasını işler. İşlenmediyse false döner.
 * @param {{ yonlendirici: any, yapilandirmaDosyasi: string|null, port: () => number, kapat: () => Promise<void>, env?: any }} ctx
 */
export async function kontrolIsle(req, res, url, ctx) {
  const yol = url.pathname;
  const metod = (req.method || 'GET').toUpperCase();
  const port = ctx.port();

  if (metod === 'GET' && (yol === '/' || yol === '/arayuz')) {
    if (!yerelHostMu(req.headers.host, port)) {
      json(res, 403, { hata: 'Yalnız yerel adresten açılabilir.' });
      return true;
    }
    const html = fs.readFileSync(ARAYUZ_DOSYASI);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    });
    res.end(html);
    return true;
  }

  if (!yol.startsWith('/api/')) return false;

  if (!guvenliIstekMi(req, port)) {
    json(res, 403, { hata: 'Bu istek yalnız yerel arayüzden yapılabilir.' });
    return true;
  }

  const env = ctx.env || process.env;
  const y = ctx.yonlendirici;

  try {
    if (metod === 'GET' && yol === '/api/durum') {
      json(res, 200, {
        adres: `http://127.0.0.1:${port}`,
        yapilandirmaDosyasi: ctx.yapilandirmaDosyasi,
        saglik: y.saglikDurumu(),
        istatistik: y.istatistikDurumu(),
        aktif: y.aktifIstekleriAl(),
        sonIstekler: y.gozlem.sonIstekleriAl(),
      });
      return true;
    }

    if (metod === 'GET' && yol === '/api/saglayicilar') {
      const liste = saglayicilariOku(env).map(({ modeller, ...s }) => ({
        ...s,
        modelSayisi: Object.keys(modeller).length,
        ucretsizSayisi: Object.values(modeller).filter((m) => m.ucretsiz).length,
      }));
      json(res, 200, { saglayicilar: liste });
      return true;
    }

    if (metod === 'GET' && yol === '/api/ucretsiz') {
      json(res, 200, await ucretsizModelleriBul(env, { canli: url.searchParams.get('canli') === '1' }));
      return true;
    }

    if (metod === 'GET' && yol === '/api/zincirler') {
      const ham = ctx.yapilandirmaDosyasi && fs.existsSync(ctx.yapilandirmaDosyasi)
        ? JSON.parse(fs.readFileSync(ctx.yapilandirmaDosyasi, 'utf8'))
        : varsayilanYapilandirma();
      json(res, 200, { modeller: ham.modeller || {} });
      return true;
    }

    if (metod === 'PUT' && yol === '/api/zincirler') {
      const govde = await govdeOku(req);
      if (!govde.modeller || typeof govde.modeller !== 'object') {
        json(res, 400, { hata: '"modeller" nesnesi gerekli.' });
        return true;
      }
      const ham = ctx.yapilandirmaDosyasi && fs.existsSync(ctx.yapilandirmaDosyasi)
        ? JSON.parse(fs.readFileSync(ctx.yapilandirmaDosyasi, 'utf8'))
        : varsayilanYapilandirma();
      ham.modeller = govde.modeller;
      const taban = ctx.yapilandirmaDosyasi ? path.dirname(ctx.yapilandirmaDosyasi) : process.cwd();
      const dogrulanmis = yapilandirmaDogrula(structuredClone(ham), taban);
      // Çalışan sunucunun adresi ve log dosyası değişmez; yalnız zincirler yenilenir.
      dogrulanmis.sunucu = y.yapilandirma.sunucu;
      dogrulanmis.logDosyasi = y.yapilandirma.logDosyasi;
      if (ctx.yapilandirmaDosyasi) {
        fs.mkdirSync(path.dirname(ctx.yapilandirmaDosyasi), { recursive: true });
        fs.writeFileSync(ctx.yapilandirmaDosyasi, `${JSON.stringify(ham, null, 2)}\n`);
      }
      y.yapilandirmaGuncelle(dogrulanmis);
      json(res, 200, { tamam: true, saglik: y.saglikDurumu() });
      return true;
    }

    if (metod === 'POST' && yol === '/api/bagla') {
      const govde = await govdeOku(req);
      let dosya;
      if (govde.genel === true) {
        dosya = path.join(
          (env.XDG_CONFIG_HOME || path.join(env.USERPROFILE || env.HOME, '.config')),
          'opencode',
          'opencode.json'
        );
      } else {
        const klasor = String(govde.klasor || '').trim();
        if (!klasor || !path.isAbsolute(klasor) || !fs.existsSync(klasor) || !fs.statSync(klasor).isDirectory()) {
          json(res, 400, { hata: 'Var olan bir proje klasörünün tam yolunu yazın.' });
          return true;
        }
        dosya = path.join(klasor, 'opencode.json');
      }
      const sonuc = opencodeDosyasinaBagla(dosya, saglayiciBlogu(y.yapilandirma, `http://127.0.0.1:${port}`), EKLENTI_KLASORU);
      json(res, 200, { tamam: true, ...sonuc, modeller: Object.keys(y.yapilandirma.modeller).map((m) => `${SAGLAYICI_KIMLIGI}/${m}`) });
      return true;
    }

    // OpenCode devir eklentisi: açılışta kendini bildirir.
    if (metod === 'POST' && yol === '/api/eklenti/merhaba') {
      y.eklentiGoruldu();
      json(res, 200, { tamam: true, saglayici: SAGLAYICI_KIMLIGI });
      return true;
    }

    // OpenCode devir eklentisi: OpenCode'un doğrudan çalıştırdığı model düştü; zincirde nereye dönülecek?
    if (metod === 'POST' && yol === '/api/eklenti/devret') {
      const govde = await govdeOku(req);
      const cevap = y.devret({
        oturum: typeof govde.oturum === 'string' ? govde.oturum : undefined,
        model: String(govde.model || ''),
        hataTuru: typeof govde.hataTuru === 'string' ? govde.hataTuru : undefined,
        retryAfterMs: Number.isFinite(govde.retryAfterMs) ? govde.retryAfterMs : null,
      });
      json(res, 200, cevap ? { tamam: true, ...cevap } : { tamam: false });
      return true;
    }

    if (metod === 'POST' && yol === '/api/kapat') {
      json(res, 200, { tamam: true });
      setTimeout(() => ctx.kapat().then(() => process.exit(0)), 200);
      return true;
    }
  } catch (err) {
    json(res, 400, { hata: String(err?.message || err) });
    return true;
  }

  json(res, 404, { hata: `Bilinmeyen uç nokta: ${metod} ${yol}` });
  return true;
}

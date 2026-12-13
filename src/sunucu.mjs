#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { yapilandirmaDogrula, yapilandirmaYukle } from './yapilandirma.mjs';
import fs from 'node:fs';
import { Yonlendirici, jsonHataGonder } from './yonlendirici.mjs';
import { kontrolIsle, varsayilanYapilandirma } from './kontrol.mjs';

/**
 * İstek gövdesini boyut sınırı ile okur.
 * @param {http.IncomingMessage} req
 * @param {number} maxBayt
 * @returns {Promise<string>}
 */
function istekGovdesiOku(req, maxBayt) {
  return new Promise((resolve, reject) => {
    const parcalar = [];
    let toplam = 0;
    let asildi = false;

    req.on('data', (parca) => {
      if (asildi) return;
      toplam += parca.length;
      if (toplam > maxBayt) {
        asildi = true;
        const err = new Error('İstek gövdesi azami boyutu aştı.');
        /** @type {any} */ (err).kod = 'GOVDE_COK_BUYUK';
        reject(err);
        return;
      }
      parcalar.push(parca);
    });
    req.on('end', () => {
      if (!asildi) resolve(Buffer.concat(parcalar).toString('utf8'));
    });
    req.on('error', reject);
  });
}

/**
 * JSON yanıtı yazar.
 * @param {http.ServerResponse} res
 * @param {number} durum
 * @param {unknown} veri
 */
function jsonYanitGonder(res, durum, veri) {
  const govde = JSON.stringify(veri, null, 2);
  res.writeHead(durum, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(govde),
  });
  res.end(govde);
}

/**
 * Yönlendirici HTTP sunucusunu oluşturur (hem CLI hem testler tarafından kullanılır).
 *
 * @param {Record<string, any>} hamYapilandirma
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   saat?: () => number,
 *   konsolYazici?: (satir: string) => void,
 *   uyariYazici?: (satir: string) => void,
 *   onDogrulanmis?: boolean,
 *   yapilandirmaDosyasi?: string | null,
 *   anahtarOkuyucu?: (id: string) => string | null
 * }} [secenekler]
 */
export function sunucuOlustur(hamYapilandirma, secenekler = {}) {
  const yapilandirma = secenekler.onDogrulanmis
    ? hamYapilandirma
    : yapilandirmaDogrula(hamYapilandirma);

  const yonlendirici = new Yonlendirici(yapilandirma, secenekler);
  let ornek;
  const kontrolBaglami = {
    yonlendirici,
    yapilandirmaDosyasi: secenekler.yapilandirmaDosyasi || null,
    env: secenekler.env,
    port: () => {
      const adres = server.address();
      return typeof adres === 'object' && adres ? adres.port : yapilandirma.sunucu.port;
    },
    kapat: () => ornek.kapat(),
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${yapilandirma.sunucu.host}:${yapilandirma.sunucu.port || 80}`);
    const yol = url.pathname;
    const metod = (req.method || 'GET').toUpperCase();

    if (metod === 'GET' && yol === '/v1/models') {
      jsonYanitGonder(res, 200, yonlendirici.modelleriListele());
      return;
    }

    if (metod === 'GET' && yol === '/saglik') {
      jsonYanitGonder(res, 200, yonlendirici.saglikDurumu());
      return;
    }

    if (metod === 'GET' && yol === '/istatistik') {
      jsonYanitGonder(res, 200, yonlendirici.istatistikDurumu());
      return;
    }

    if (metod === 'POST' && (yol === '/v1/chat/completions' || yol === '/chat/completions')) {
      let hamMetin;
      try {
        hamMetin = await istekGovdesiOku(req, yapilandirma.sunucu.maxIstekBoyutuBayt);
      } catch (err) {
        if (/** @type {any} */ (err)?.kod === 'GOVDE_COK_BUYUK') {
          jsonHataGonder(res, 413, {
            message: 'İstek gövdesi izin verilen azami boyutu aştı.',
            type: 'invalid_request_error',
            code: 'payload_too_large',
          });
          return;
        }
        jsonHataGonder(res, 400, {
          message: `İstek gövdesi okunamadı: ${err.message}`,
          type: 'invalid_request_error',
          code: 'invalid_body',
        });
        return;
      }

      let govde;
      try {
        govde = JSON.parse(hamMetin || '{}');
      } catch {
        jsonHataGonder(res, 400, {
          message: 'Geçersiz JSON istek gövdesi.',
          type: 'invalid_request_error',
          code: 'invalid_json',
        });
        return;
      }

      if (!govde || typeof govde !== 'object' || Array.isArray(govde)) {
        jsonHataGonder(res, 400, {
          message: 'İstek gövdesi bir JSON nesnesi olmalıdır.',
          type: 'invalid_request_error',
          code: 'invalid_request',
        });
        return;
      }

      if (typeof govde.model !== 'string' || !govde.model.trim()) {
        jsonHataGonder(res, 400, {
          message: '"model" alanı zorunludur.',
          type: 'invalid_request_error',
          code: 'missing_model',
        });
        return;
      }

      if (!Array.isArray(govde.messages) || govde.messages.length === 0) {
        jsonHataGonder(res, 400, {
          message: '"messages" alanı en az bir mesaj içeren dizi olmalıdır.',
          type: 'invalid_request_error',
          code: 'missing_messages',
        });
        return;
      }

      const iptalKontrolcusu = new AbortController();
      const kapatmaDinleyici = () => {
        if (!res.writableEnded) {
          iptalKontrolcusu.abort();
        }
      };
      res.on('close', kapatmaDinleyici);

      try {
        await yonlendirici.sohbetTamamlamaIsle(govde, res, iptalKontrolcusu.signal, req.headers);
      } catch (err) {
        yonlendirici.gozlem.uyariYaz(`Beklenmeyen sunucu hatası: ${err.message}`);
        jsonHataGonder(res, 500, {
          message: 'Yönlendirici iç hatası oluştu.',
          type: 'server_error',
          code: 'internal_error',
        });
      } finally {
        res.removeListener('close', kapatmaDinleyici);
      }
      return;
    }

    if (await kontrolIsle(req, res, url, kontrolBaglami)) return;

    jsonHataGonder(res, 404, {
      message: `Bilinmeyen uç nokta: ${metod} ${yol}`,
      type: 'invalid_request_error',
      code: 'not_found',
    });
  });

  ornek = {
    server,
    yonlendirici,
    yapilandirma,
    baslat() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(yapilandirma.sunucu.port, yapilandirma.sunucu.host, () => {
          server.removeListener('error', reject);
          const adres = server.address();
          const gercekPort = typeof adres === 'object' && adres ? adres.port : yapilandirma.sunucu.port;
          resolve({
            host: yapilandirma.sunucu.host,
            port: gercekPort,
            url: `http://${yapilandirma.sunucu.host}:${gercekPort}`,
          });
        });
      });
    },
    kapat() {
      return new Promise((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      });
    },
  };
  return ornek;
}

/**
 * CLI argümanlarını ayrıştırır.
 * @param {string[]} argv
 */
export function cliArgumanlariAyristir(argv) {
  const sonuc = {
    config: 'yonlendirici.json',
    host: null,
    port: null,
    logDosyasi: null,
    yardim: false,
    olustur: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      sonuc.yardim = true;
    } else if (arg === '--config' || arg === '-c') {
      sonuc.config = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--config=')) {
      sonuc.config = arg.slice('--config='.length);
    } else if (arg === '--host') {
      sonuc.host = argv[i + 1];
      i += 1;
    } else if (arg === '--port' || arg === '-p') {
      sonuc.port = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--olustur') {
      sonuc.olustur = true;
    } else if (arg === '--log-file') {
      sonuc.logDosyasi = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`Bilinmeyen argüman: ${arg}`);
    }
  }

  return sonuc;
}

function yardimYazdir() {
  console.log(`Ücretsiz Yönlendirici (OpenAI-uyumlu yerel failover router)

Kullanım:
  node src/sunucu.mjs --config yonlendirici.json [seçenekler]

Seçenekler:
  -c, --config <dosya>   Yapılandırma JSON dosyası (varsayılan: yonlendirici.json)
      --host <adres>     Dinleme adresi (varsayılan: 127.0.0.1)
  -p, --port <port>      Dinleme portu (varsayılan: 43100)
      --log-file <dosya> JSONL log dosyası yolunu geçersiz kılar
      --olustur          Yapılandırma dosyası yoksa boş zincirlerle oluşturur
  -h, --help             Bu yardım metnini gösterir

Uç noktalar:
  POST /v1/chat/completions   Sohbet tamamlama (stream ve stream olmayan)
  GET  /v1/models             Sanal modeller listesi
  GET  /saglik                Hedef sağlık ve soğuma durumu
  GET  /istatistik            İstek ve geçiş istatistikleri
  GET  /                      Kontrol arayüzü (zincirler, ücretsiz modeller, bağlama)`);
}

async function cliCalistir() {
  let arglar;
  try {
    arglar = cliArgumanlariAyristir(process.argv.slice(2));
  } catch (err) {
    console.error(`Hata: ${err.message}`);
    process.exit(1);
  }

  if (arglar.yardim) {
    yardimYazdir();
    return;
  }

  if (!arglar.config) {
    console.error('Hata: --config parametresi için bir dosya yolu verilmelidir.');
    process.exit(1);
  }

  if (arglar.olustur && !fs.existsSync(arglar.config)) {
    fs.mkdirSync(path.dirname(path.resolve(arglar.config)), { recursive: true });
    fs.writeFileSync(arglar.config, `${JSON.stringify(varsayilanYapilandirma(), null, 2)}
`);
    console.log(`Yeni yapılandırma oluşturuldu: ${path.resolve(arglar.config)}`);
  }

  let yapilandirma;
  try {
    yapilandirma = yapilandirmaYukle(arglar.config);
  } catch (err) {
    console.error(`Yapılandırma hatası: ${err.message}`);
    process.exit(1);
  }

  if (arglar.host) yapilandirma.sunucu.host = arglar.host;
  if (arglar.port !== null && !Number.isNaN(arglar.port)) yapilandirma.sunucu.port = arglar.port;
  if (arglar.logDosyasi) yapilandirma.logDosyasi = path.resolve(arglar.logDosyasi);

  const ornek = sunucuOlustur(yapilandirma, { onDogrulanmis: true, yapilandirmaDosyasi: path.resolve(arglar.config) });
  const bilgi = await ornek.baslat();

  const modelAdlari = Object.keys(yapilandirma.modeller).join(', ');
  console.log(`Ücretsiz Yönlendirici hazır → ${bilgi.url}`);
  console.log(`Kontrol arayüzü: ${bilgi.url}/`);
  console.log(`Sanal modeller: ${modelAdlari}`);
  if (yapilandirma.logDosyasi) {
    console.log(`JSONL log: ${yapilandirma.logDosyasi}`);
  }

  // Başlangıçta eksik ortam değişkenlerini uyar (anahtar değeri asla yazdırılmaz)
  const saglik = ornek.yonlendirici.saglikDurumu();
  for (const [sanalAd, m] of Object.entries(saglik.modeller)) {
    for (const h of m.hedefler) {
      if (h.durum === 'eksik_anahtar') {
        console.warn(`[UYARI] ${sanalAd} → ${h.etiket}: "${h.apiKeyEnv}" ortam değişkeni tanımlı değil.`);
      }
    }
  }

  const temizKapat = async (sinyal) => {
    console.log(`\n${sinyal} alındı, sunucu kapatılıyor...`);
    await ornek.kapat();
    process.exit(0);
  };

  process.on('SIGINT', () => temizKapat('SIGINT'));
  process.on('SIGTERM', () => temizKapat('SIGTERM'));
}

const suAnkiDosya = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(suAnkiDosya)) {
  cliCalistir().catch((err) => {
    console.error(`Başlatma hatası: ${err.message}`);
    process.exit(1);
  });
}

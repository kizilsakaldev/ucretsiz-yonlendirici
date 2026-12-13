import http from 'node:http';
import https from 'node:https';
import { StringDecoder } from 'node:string_decoder';
import {
  SseAyristirici,
  anlamliDeltaVarMi,
  bitisNedeniVarMi,
  modelAlaniYenidenYaz,
  streamOlmayanYanitKontrol,
} from './akistan.mjs';
import { retryAfterAyristir } from './soguma.mjs';

/**
 * İstemcinin (OpenCode/OpenChamber) kendi gönderdiği kimlik başlıkları. OpenCode bunları doğrudan
 * çağırdığı her sağlayıcıya ekler; yönlendirici araya girince kayboluyorlardı. Örneğin OpenCode Zen'in
 * ücretsiz modelleri bunlar olmadan "Free models work in OpenCode" diye 429 döndürüyordu (7–8 Ara 2026).
 * Yalnız bu liste iletilir: Authorization, Cookie, Host vb. asla iletilmez, değerler uydurulmaz.
 */
const ILETILEN_BASLIK = /^(user-agent|x-opencode-[a-z0-9-]+|x-session-affinity|x-session-id|x-parent-session-id)$/i;

/**
 * Gelen istek başlıklarından iletilecek istemci kimlik başlıklarını süzer.
 * @param {Record<string, string | string[] | undefined>} [gelen]
 * @returns {Record<string, string>}
 */
export function istemciBasliklariniSuz(gelen = {}) {
  const sonuc = {};
  for (const [ad, deger] of Object.entries(gelen || {})) {
    if (!ILETILEN_BASLIK.test(ad) || deger == null) continue;
    const metin = Array.isArray(deger) ? deger.join(', ') : String(deger);
    if (metin && !/[\r\n]/.test(metin)) sonuc[ad.toLowerCase()] = metin;
  }
  return sonuc;
}

const TLS_HATA_KODLARI = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REVOKED',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'HOSTNAME_MISMATCH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
]);

/**
 * Node.js ağ/TLS hatasını sınıflandırır.
 * @param {any} err
 * @returns {'tls_hatasi' | 'ag_hatasi'}
 */
export function agHatasiniSiniflandir(err) {
  const kod = String(err?.code || '');
  const mesaj = String(err?.message || '');
  if (
    TLS_HATA_KODLARI.has(kod)
    || kod.startsWith('ERR_TLS_')
    || kod.startsWith('ERR_SSL_')
    || /certificate|self[- ]signed|tls|ssl/i.test(mesaj)
  ) {
    return 'tls_hatasi';
  }
  return 'ag_hatasi';
}

/**
 * HTTP durum kodunu failover sınıflandırmasına eşler.
 * @param {number} durum
 * @returns {{ hataTuru: string, yapilandirmaHatasi: boolean }}
 */
export function httpDurumSiniflandir(durum) {
  if (durum === 429) {
    return { hataTuru: 'hiz_siniri', yapilandirmaHatasi: false };
  }
  if (durum === 408) {
    return { hataTuru: 'istek_zaman_asimi', yapilandirmaHatasi: false };
  }
  if (durum === 409) {
    return { hataTuru: 'cakisma', yapilandirmaHatasi: false };
  }
  if (durum >= 500 && durum <= 599) {
    return { hataTuru: 'sunucu_hatasi', yapilandirmaHatasi: false };
  }
  if (durum === 400 || durum === 401 || durum === 403 || durum === 404) {
    return { hataTuru: 'yapilandirma_hatasi', yapilandirmaHatasi: true };
  }
  return { hataTuru: 'http_hatasi', yapilandirmaHatasi: false };
}

/**
 * Hata gövdesinden (varsa) `retry_after` değerini milisaniye olarak çıkarır.
 * @param {string} govdeMetin
 * @returns {number | null}
 */
function govdedenRetryAfterCikar(govdeMetin) {
  if (!govdeMetin) return null;
  try {
    const json = JSON.parse(govdeMetin);
    const ham = json?.error?.retry_after ?? json?.retry_after;
    return retryAfterAyristir(ham);
  } catch {
    return null;
  }
}

/**
 * İstemciye akış ortası kopma hatasını OpenAI SSE biçiminde yazar (yanıt uydurmaz).
 * @param {http.ServerResponse} istemciRes
 * @param {string} mesaj
 */
function istemciyeAkisHatasiYaz(istemciRes, mesaj) {
  if (istemciRes.writableEnded || istemciRes.destroyed) return;
  const hataOlayi = {
    error: {
      message: mesaj,
      type: 'stream_error',
      code: 'stream_interrupted',
    },
  };
  try {
    istemciRes.write(`data: ${JSON.stringify(hataOlayi)}\n\n`);
    istemciRes.end();
  } catch {
    // İstemci zaten kapanmış olabilir
  }
}

/**
 * Tek bir üst hedefe OpenAI chat/completions isteği gönderir.
 *
 * - Akışlı (`stream: true`) isteklerde ilk anlamlı delta gelene kadar yanıtı tamponlar.
 * - İlk anlamlı deltadan önce oluşan tüm hatalarda istemciye hiçbir bayt yazmadan
 *   `onaylandi: false` ile döner; yönlendirici sessizce sıradaki hedefe geçer.
 * - İlk anlamlı delta istemciye aktıktan sonra akış koparsa düzgün SSE hata olayı
 *   yazar ve `durum: 'akis_koptu', onaylandi: true` ile döner.
 *
 * @param {{
 *   hedef: Record<string, any>,
 *   apiAnahtari: string | null,
 *   sanalModel: string,
 *   istemciGovdesi: Record<string, any>,
 *   akis: boolean,
 *   istemciRes: http.ServerResponse,
 *   iptalSinyali: AbortSignal,
 *   ttftMs: number,
 *   akisBostaMs: number,
 *   toplamIstekMs: number
 * }} secenekler
 * @returns {Promise<{
 *   durum: 'basarili' | 'basarisiz' | 'akis_koptu' | 'istemci_iptal',
 *   onaylandi: boolean,
 *   httpDurum: number | null,
 *   hataTuru: string | null,
 *   yapilandirmaHatasi: boolean,
 *   retryAfterMs: number | null,
 *   sureMs: number
 * }>}
 */
export function hedefeIstekGonder(secenekler) {
  const {
    hedef,
    apiAnahtari,
    sanalModel,
    istemciGovdesi,
    akis,
    istemciRes,
    iptalSinyali,
    ttftMs,
    akisBostaMs,
    toplamIstekMs,
  } = secenekler;

  const baslangic = Date.now();
  const hedefUrl = new URL(`${hedef.baseURL}/chat/completions`);
  const modul = hedefUrl.protocol === 'https:' ? https : http;

  // İsteğin TAMAMI (messages, tools, vb.) birebir korunur; yalnız model adı hedefin modeline çevrilir.
  const gidenGovde = JSON.stringify({
    ...istemciGovdesi,
    model: hedef.model,
  });

  const basliklar = {
    ...istemciBasliklariniSuz(secenekler.istemciBasliklari),
    ...hedef.ekstraBasliklar,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(gidenGovde),
    Accept: akis ? 'text/event-stream' : 'application/json',
  };

  if (apiAnahtari) {
    basliklar.Authorization = `Bearer ${apiAnahtari}`;
  }

  return new Promise((resolve) => {
    let bitti = false;
    let onaylandi = false;
    let ustReq = null;
    let ttftZamanlayici = null;
    let bostaZamanlayici = null;
    let toplamZamanlayici = null;

    const zamanlayicilariTemizle = () => {
      if (ttftZamanlayici) {
        clearTimeout(ttftZamanlayici);
        ttftZamanlayici = null;
      }
      if (bostaZamanlayici) {
        clearTimeout(bostaZamanlayici);
        bostaZamanlayici = null;
      }
      if (toplamZamanlayici) {
        clearTimeout(toplamZamanlayici);
        toplamZamanlayici = null;
      }
    };

    const iptalDinleyici = () => {
      if (bitti) return;
      bitir({
        durum: 'istemci_iptal',
        onaylandi,
        httpDurum: null,
        hataTuru: 'istemci_iptal',
        yapilandirmaHatasi: false,
        retryAfterMs: null,
      });
      if (ustReq) {
        try { ustReq.destroy(); } catch {}
      }
    };

    const bitir = (sonuc) => {
      if (bitti) return;
      bitti = true;
      zamanlayicilariTemizle();
      iptalSinyali.removeEventListener('abort', iptalDinleyici);
      resolve({
        ...sonuc,
        sureMs: Date.now() - baslangic,
      });
    };

    if (iptalSinyali.aborted) {
      bitir({
        durum: 'istemci_iptal',
        onaylandi: false,
        httpDurum: null,
        hataTuru: 'istemci_iptal',
        yapilandirmaHatasi: false,
        retryAfterMs: null,
      });
      return;
    }
    iptalSinyali.addEventListener('abort', iptalDinleyici, { once: true });

    // İlk anlamlı parça (TTFT) zaman aşımı
    ttftZamanlayici = setTimeout(() => {
      if (bitti || onaylandi) return;
      bitir({
        durum: 'basarisiz',
        onaylandi: false,
        httpDurum: null,
        hataTuru: 'ttft_zaman_asimi',
        yapilandirmaHatasi: false,
        retryAfterMs: null,
      });
      if (ustReq) {
        try { ustReq.destroy(); } catch {}
      }
    }, ttftMs);

    ustReq = modul.request(
      hedefUrl,
      {
        method: 'POST',
        headers: basliklar,
      },
      (ustRes) => {
        const httpDurum = ustRes.statusCode || 0;

        // 2xx dışı HTTP yanıtları
        if (httpDurum < 200 || httpDurum >= 300) {
          const parcalar = [];
          let toplamBayt = 0;
          const MAX_HATA_GOVDE = 32 * 1024;

          ustRes.on('data', (parca) => {
            if (toplamBayt < MAX_HATA_GOVDE) {
              parcalar.push(parca);
              toplamBayt += parca.length;
            }
          });

          const hataBitir = () => {
            const govde = Buffer.concat(parcalar).toString('utf8');
            const sinif = httpDurumSiniflandir(httpDurum);
            let retryAfterMs = retryAfterAyristir(ustRes.headers['retry-after']);
            if (retryAfterMs === null && httpDurum === 429) {
              retryAfterMs = govdedenRetryAfterCikar(govde);
            }
            bitir({
              durum: 'basarisiz',
              onaylandi: false,
              httpDurum,
              hataTuru: sinif.hataTuru,
              yapilandirmaHatasi: sinif.yapilandirmaHatasi,
              retryAfterMs,
            });
          };

          ustRes.on('end', hataBitir);
          ustRes.on('error', hataBitir);
          ustRes.on('close', () => {
            if (!bitti) hataBitir();
          });
          return;
        }

        // === STREAM OLMAYAN YANIT ===
        if (!akis) {
          let ilkBaytGeldi = false;
          const parcalar = [];

          const toplamSure = Math.max(ttftMs, toplamIstekMs);
          toplamZamanlayici = setTimeout(() => {
            if (bitti) return;
            bitir({
              durum: 'basarisiz',
              onaylandi: false,
              httpDurum,
              hataTuru: 'ttft_zaman_asimi',
              yapilandirmaHatasi: false,
              retryAfterMs: null,
            });
            try { ustReq.destroy(); } catch {}
          }, toplamSure);

          ustRes.on('data', (parca) => {
            if (!ilkBaytGeldi && parca.length > 0) {
              ilkBaytGeldi = true;
              if (ttftZamanlayici) {
                clearTimeout(ttftZamanlayici);
                ttftZamanlayici = null;
              }
            }
            parcalar.push(parca);
          });

          ustRes.on('error', (err) => {
            bitir({
              durum: 'basarisiz',
              onaylandi: false,
              httpDurum,
              hataTuru: agHatasiniSiniflandir(err),
              yapilandirmaHatasi: false,
              retryAfterMs: null,
            });
          });

          ustRes.on('end', () => {
            if (bitti) return;
            if (!ustRes.complete) {
              bitir({
                durum: 'basarisiz',
                onaylandi: false,
                httpDurum,
                hataTuru: 'akis_koptu',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
              return;
            }
            const hamMetin = Buffer.concat(parcalar).toString('utf8');
            let parsed;
            try {
              parsed = JSON.parse(hamMetin);
            } catch {
              bitir({
                durum: 'basarisiz',
                onaylandi: false,
                httpDurum,
                hataTuru: 'gecersiz_yanit',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
              return;
            }

            const kontrol = streamOlmayanYanitKontrol(parsed);
            if (!kontrol.gecerli) {
              bitir({
                durum: 'basarisiz',
                onaylandi: false,
                httpDurum,
                hataTuru: kontrol.hataTuru || 'bos_yanit',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
              return;
            }

            const yenidenYazilmis = modelAlaniYenidenYaz(parsed, sanalModel);
            const cikti = JSON.stringify(yenidenYazilmis);
            onaylandi = true;

            if (!istemciRes.writableEnded && !istemciRes.destroyed) {
              istemciRes.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(cikti),
                'X-Yonlendirici-Hedef': `${hedef.saglayici}/${hedef.model}`,
              });
              istemciRes.end(cikti);
            }

            bitir({
              durum: 'basarili',
              onaylandi: true,
              httpDurum: 200,
              hataTuru: null,
              yapilandirmaHatasi: false,
              retryAfterMs: null,
            });
          });

          ustRes.on('close', () => {
            if (!bitti && !ustRes.complete) {
              bitir({
                durum: 'basarisiz',
                onaylandi: false,
                httpDurum,
                hataTuru: 'akis_koptu',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
            }
          });
          return;
        }

        // === STREAM (SSE) YANIT ===
        const decoder = new StringDecoder('utf8');
        const ayristirici = new SseAyristirici();
        /** @type {string[]} */
        const tamponSatirlar = [];
        let doneGoruldu = false;
        let bitisGoruldu = false;

        const bostaZamanlayiciSifirla = () => {
          if (bostaZamanlayici) clearTimeout(bostaZamanlayici);
          bostaZamanlayici = setTimeout(() => {
            if (bitti) return;
            if (onaylandi) {
              istemciyeAkisHatasiYaz(
                istemciRes,
                `Üst sağlayıcı (${hedef.saglayici}/${hedef.model}) akış ortasında yanıt vermeyi kesti.`
              );
              bitir({
                durum: 'akis_koptu',
                onaylandi: true,
                httpDurum: 200,
                hataTuru: 'akis_koptu',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
            } else {
              bitir({
                durum: 'basarisiz',
                onaylandi: false,
                httpDurum: 200,
                hataTuru: 'ttft_zaman_asimi',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
            }
            try { ustReq.destroy(); } catch {}
          }, akisBostaMs);
        };

        const akisiOnayla = () => {
          if (onaylandi) return;
          onaylandi = true;
          if (ttftZamanlayici) {
            clearTimeout(ttftZamanlayici);
            ttftZamanlayici = null;
          }
          if (!istemciRes.writableEnded && !istemciRes.destroyed) {
            istemciRes.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
              'X-Yonlendirici-Hedef': `${hedef.saglayici}/${hedef.model}`,
            });
            for (const satir of tamponSatirlar) {
              istemciRes.write(satir);
            }
          }
          tamponSatirlar.length = 0;
          bostaZamanlayiciSifirla();
        };

        const olaylariIsle = (olaylar) => {
          for (const olay of olaylar) {
            if (bitti) return;
            if (olay.tur === 'yorum') continue;

            if (olay.tur === 'done') {
              doneGoruldu = true;
              if (onaylandi && !istemciRes.writableEnded && !istemciRes.destroyed) {
                istemciRes.write('data: [DONE]\n\n');
              }
              continue;
            }

            let parsed;
            try {
              parsed = JSON.parse(olay.veri || '');
            } catch {
              // Bozuk SSE JSON parçası: onay öncesi görmezden gelinir; akış boş biterse failover tetiklenir
              continue;
            }

            // Üst sağlayıcı HTTP 200 SSE içinde hata nesnesi döndürdüyse
            if (parsed && typeof parsed === 'object' && parsed.error && !Array.isArray(parsed.choices)) {
              if (!onaylandi) {
                bitir({
                  durum: 'basarisiz',
                  onaylandi: false,
                  httpDurum: 200,
                  hataTuru: 'saglayici_ici_hata',
                  yapilandirmaHatasi: false,
                  retryAfterMs: null,
                });
                try { ustReq.destroy(); } catch {}
                return;
              }
              istemciyeAkisHatasiYaz(
                istemciRes,
                parsed.error?.message || 'Üst sağlayıcı akış içinde hata döndürdü.'
              );
              bitir({
                durum: 'akis_koptu',
                onaylandi: true,
                httpDurum: 200,
                hataTuru: 'saglayici_ici_hata',
                yapilandirmaHatasi: false,
                retryAfterMs: null,
              });
              try { ustReq.destroy(); } catch {}
              return;
            }

            if (bitisNedeniVarMi(parsed)) {
              bitisGoruldu = true;
            }

            const yenidenYazilmis = modelAlaniYenidenYaz(parsed, sanalModel);
            const sseSatiri = `data: ${JSON.stringify(yenidenYazilmis)}\n\n`;

            if (!onaylandi) {
              tamponSatirlar.push(sseSatiri);
              if (anlamliDeltaVarMi(parsed)) {
                akisiOnayla();
              }
            } else {
              bostaZamanlayiciSifirla();
              if (!istemciRes.writableEnded && !istemciRes.destroyed) {
                istemciRes.write(sseSatiri);
              }
            }
          }
        };

        const kopmaIsle = () => {
          if (bitti) return;
          if (!onaylandi) {
            bitir({
              durum: 'basarisiz',
              onaylandi: false,
              httpDurum: 200,
              hataTuru: 'akis_koptu',
              yapilandirmaHatasi: false,
              retryAfterMs: null,
            });
            return;
          }
          istemciyeAkisHatasiYaz(
            istemciRes,
            `Akış ortasında üst sağlayıcı (${hedef.saglayici}/${hedef.model}) bağlantısı koptu.`
          );
          bitir({
            durum: 'akis_koptu',
            onaylandi: true,
            httpDurum: 200,
            hataTuru: 'akis_koptu',
            yapilandirmaHatasi: false,
            retryAfterMs: null,
          });
        };

        ustRes.on('data', (parca) => {
          if (bitti) return;
          const metin = decoder.write(parca);
          if (metin) {
            olaylariIsle(ayristirici.besle(metin));
          }
        });

        ustRes.on('error', () => {
          kopmaIsle();
        });

        ustRes.on('aborted', () => {
          kopmaIsle();
        });

        ustRes.on('end', () => {
          if (bitti) return;
          const kalan = decoder.end();
          if (kalan) {
            olaylariIsle(ayristirici.besle(kalan));
          }
          olaylariIsle(ayristirici.bitir());
          if (bitti) return;

          if (!ustRes.complete) {
            kopmaIsle();
            return;
          }

          if (!onaylandi) {
            // 200 döndü ama tek bir anlamlı delta bile gelmedi -> boş yanıt!
            bitir({
              durum: 'basarisiz',
              onaylandi: false,
              httpDurum: 200,
              hataTuru: 'bos_yanit',
              yapilandirmaHatasi: false,
              retryAfterMs: null,
            });
            return;
          }

          // Onaylandı ama ne [DONE] ne de finish_reason geldiyse akış yarım kalmış demektir
          if (!doneGoruldu && !bitisGoruldu) {
            kopmaIsle();
            return;
          }

          if (!istemciRes.writableEnded && !istemciRes.destroyed) {
            if (!doneGoruldu) {
              istemciRes.write('data: [DONE]\n\n');
            }
            istemciRes.end();
          }

          bitir({
            durum: 'basarili',
            onaylandi: true,
            httpDurum: 200,
            hataTuru: null,
            yapilandirmaHatasi: false,
            retryAfterMs: null,
          });
        });

        ustRes.on('close', () => {
          if (!bitti && !ustRes.complete) {
            kopmaIsle();
          }
        });
      }
    );

    ustReq.on('error', (err) => {
      if (bitti) return;
      if (onaylandi) {
        istemciyeAkisHatasiYaz(
          istemciRes,
          `Akış ortasında üst sağlayıcı (${hedef.saglayici}/${hedef.model}) bağlantı hatası oluştu.`
        );
        bitir({
          durum: 'akis_koptu',
          onaylandi: true,
          httpDurum: 200,
          hataTuru: 'akis_koptu',
          yapilandirmaHatasi: false,
          retryAfterMs: null,
        });
        return;
      }
      bitir({
        durum: 'basarisiz',
        onaylandi: false,
        httpDurum: null,
        hataTuru: agHatasiniSiniflandir(err),
        yapilandirmaHatasi: false,
        retryAfterMs: null,
      });
    });

    ustReq.write(gidenGovde);
    ustReq.end();
  });
}

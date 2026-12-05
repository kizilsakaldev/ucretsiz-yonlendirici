import crypto from 'node:crypto';
import { tahminiTokenHesapla } from './baglam.mjs';
import { GozlemYoneticisi } from './gozlem.mjs';
import { hedefeIstekGonder } from './istekci.mjs';
import { SogumaYoneticisi } from './soguma.mjs';
import { apiAnahtariCoz, hedefEtiketi } from './yapilandirma.mjs';

/**
 * OpenAI uyumlu JSON hata yanıtı gönderir.
 * @param {import('node:http').ServerResponse} res
 * @param {number} httpDurum
 * @param {{ message: string, type: string, code: string, retry_after?: number }} hata
 * @param {Record<string, string>} [ekBasliklar]
 */
export function jsonHataGonder(res, httpDurum, hata, ekBasliklar = {}) {
  if (res.writableEnded || res.destroyed) return;
  const govde = JSON.stringify({ error: hata });
  res.writeHead(httpDurum, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(govde),
    ...ekBasliklar,
  });
  res.end(govde);
}

/**
 * Çok hedefli yedekleme yönlendiricisi (failover router) çekirdeği.
 */
export class Yonlendirici {
  /**
   * @param {Record<string, any>} yapilandirma
   * @param {{
   *   env?: NodeJS.ProcessEnv,
   *   saat?: () => number,
   *   konsolYazici?: (satir: string) => void,
   *   uyariYazici?: (satir: string) => void
   * }} [secenekler]
   */
  constructor(yapilandirma, secenekler = {}) {
    this.yapilandirma = yapilandirma;
    this.env = secenekler.env || process.env;
    this.saat = secenekler.saat || (() => Date.now());
    this.soguma = new SogumaYoneticisi(yapilandirma.soguma, this.saat);
    this.gozlem = new GozlemYoneticisi({
      logDosyasi: yapilandirma.logDosyasi,
      konsolLog: yapilandirma.konsolLog,
      konsolYazici: secenekler.konsolYazici,
      uyariYazici: secenekler.uyariYazici,
    });
  }

  /**
   * `GET /v1/models` yanıtını üretir.
   */
  modelleriListele() {
    const olusturulma = Math.floor(this.gozlem.baslangicZamani / 1000);
    return {
      object: 'list',
      data: Object.values(this.yapilandirma.modeller).map((m) => ({
        id: m.ad,
        object: 'model',
        created: olusturulma,
        owned_by: 'ucretsiz-yonlendirici',
      })),
    };
  }

  /**
   * `GET /saglik` yanıtını üretir.
   */
  saglikDurumu() {
    const modeller = {};
    for (const [sanalAd, tanim] of Object.entries(this.yapilandirma.modeller)) {
      modeller[sanalAd] = {
        aciklama: tanim.aciklama,
        hedefler: tanim.hedefler.map((h) => {
          const anahtarDurumu = apiAnahtariCoz(h, this.env);
          const sogumaDurumu = this.soguma.durumOzeti(h.anahtar);
          let durum = 'hazir';
          if (anahtarDurumu.gerekli && !anahtarDurumu.mevcut) {
            durum = 'eksik_anahtar';
          } else if (sogumaDurumu.sogumada) {
            durum = 'sogumada';
          }
          return {
            etiket: hedefEtiketi(h),
            saglayici: h.saglayici,
            model: h.model,
            apiKeyEnv: h.apiKeyEnv,
            anahtarMevcut: anahtarDurumu.mevcut,
            maxBaglam: h.maxBaglam,
            durum,
            ...sogumaDurumu,
          };
        }),
      };
    }

    return {
      durum: 'ok',
      zaman: new Date(this.saat()).toISOString(),
      calismaSuresiSn: Math.floor((Date.now() - this.gozlem.baslangicZamani) / 1000),
      modeller,
    };
  }

  /**
   * `GET /istatistik` yanıtını üretir.
   */
  istatistikDurumu() {
    return this.gozlem.istatistikOzeti();
  }

  /**
   * `POST /v1/chat/completions` isteğini sanal model zinciri üzerinden yönlendirir.
   *
   * @param {Record<string, any>} istemciGovdesi
   * @param {import('node:http').ServerResponse} istemciRes
   * @param {AbortSignal} iptalSinyali
   */
  async sohbetTamamlamaIsle(istemciGovdesi, istemciRes, iptalSinyali) {
    const baslangicMs = Date.now();
    const istekId = `istek-${crypto.randomBytes(6).toString('hex')}`;
    const sanalModel = String(istemciGovdesi.model || '').trim();
    const modelTanimi = this.yapilandirma.modeller[sanalModel];

    if (!modelTanimi) {
      jsonHataGonder(istemciRes, 404, {
        message: `Bilinmeyen sanal model: "${sanalModel}". Tanımlı modeller: ${Object.keys(this.yapilandirma.modeller).join(', ')}`,
        type: 'invalid_request_error',
        code: 'model_not_found',
      });
      return;
    }

    const akis = Boolean(istemciGovdesi.stream);
    const tahminiToken = tahminiTokenHesapla(istemciGovdesi);
    const denemeler = [];
    let secilenHedef = null;
    /** @type {'basarili' | 'basarisiz' | 'akis_koptu' | 'istemci_iptal'} */
    let genelSonuc = 'basarisiz';

    for (const hedef of modelTanimi.hedefler) {
      if (iptalSinyali.aborted) {
        genelSonuc = 'istemci_iptal';
        break;
      }

      const etiket = hedefEtiketi(hedef);

      // 1. Bağlam taşması kontrolü (soğumaya almadan atla)
      if (hedef.maxBaglam && tahminiToken > hedef.maxBaglam) {
        denemeler.push({
          hedef: etiket,
          saglayici: hedef.saglayici,
          model: hedef.model,
          durum: 'atlandi',
          httpDurum: null,
          hataTuru: 'baglam_astim',
          sureMs: 0,
          sogumaSn: 0,
        });
        continue;
      }

      // 2. API anahtarı ortam değişkeni kontrolü
      const anahtarBilgisi = apiAnahtariCoz(hedef, this.env);
      if (anahtarBilgisi.gerekli && !anahtarBilgisi.mevcut) {
        this.gozlem.uyariYaz(
          `Eksik ortam değişkeni "${hedef.apiKeyEnv}": ${etiket} atlanıyor.`
        );
        denemeler.push({
          hedef: etiket,
          saglayici: hedef.saglayici,
          model: hedef.model,
          durum: 'atlandi',
          httpDurum: null,
          hataTuru: 'eksik_anahtar',
          sureMs: 0,
          sogumaSn: 0,
        });
        continue;
      }

      // 3. Soğuma (circuit breaker) kontrolü
      if (this.soguma.sogumadaMi(hedef.anahtar)) {
        const kalanSn = this.soguma.kalanSureMs(hedef.anahtar) / 1000;
        denemeler.push({
          hedef: etiket,
          saglayici: hedef.saglayici,
          model: hedef.model,
          durum: 'atlandi',
          httpDurum: null,
          hataTuru: 'sogumada',
          sureMs: 0,
          sogumaSn: kalanSn,
        });
        continue;
      }

      // 4. Hedefe gerçek isteği gönder
      const sonuc = await hedefeIstekGonder({
        hedef,
        apiAnahtari: anahtarBilgisi.anahtar,
        sanalModel,
        istemciGovdesi,
        akis,
        istemciRes,
        iptalSinyali,
        ttftMs: hedef.ttftMs ?? this.yapilandirma.zamanAsimi.ttftMs,
        akisBostaMs: this.yapilandirma.zamanAsimi.akisBostaMs,
        toplamIstekMs: this.yapilandirma.zamanAsimi.toplamIstekMs,
      });

      if (sonuc.durum === 'basarili') {
        this.soguma.basariKaydet(hedef.anahtar);
        secilenHedef = etiket;
        genelSonuc = 'basarili';
        denemeler.push({
          hedef: etiket,
          saglayici: hedef.saglayici,
          model: hedef.model,
          durum: 'basarili',
          httpDurum: sonuc.httpDurum,
          hataTuru: null,
          sureMs: sonuc.sureMs,
          sogumaSn: 0,
        });
        break;
      }

      if (sonuc.durum === 'istemci_iptal') {
        genelSonuc = 'istemci_iptal';
        denemeler.push({
          hedef: etiket,
          saglayici: hedef.saglayici,
          model: hedef.model,
          durum: 'basarisiz',
          httpDurum: sonuc.httpDurum,
          hataTuru: 'istemci_iptal',
          sureMs: sonuc.sureMs,
          sogumaSn: 0,
        });
        break;
      }

      // Başarısız veya akış ortası kopma -> hedefi soğumaya al
      const uygulananSogumaMs = this.soguma.hataKaydet(hedef.anahtar, {
        hataTuru: sonuc.hataTuru || 'bilinmeyen_hata',
        httpDurum: sonuc.httpDurum,
        retryAfterMs: sonuc.retryAfterMs,
        yapilandirmaHatasi: sonuc.yapilandirmaHatasi,
      });
      const sogumaSn = uygulananSogumaMs / 1000;

      if (sonuc.yapilandirmaHatasi) {
        this.gozlem.uyariYaz(
          `Hedef yapılandırma hatası: ${etiket} (HTTP ${sonuc.httpDurum}) → ${Math.round(sogumaSn)} sn soğumaya alındı.`
        );
      }

      denemeler.push({
        hedef: etiket,
        saglayici: hedef.saglayici,
        model: hedef.model,
        durum: sonuc.durum === 'akis_koptu' ? 'akis_koptu' : 'basarisiz',
        httpDurum: sonuc.httpDurum,
        hataTuru: sonuc.hataTuru,
        sureMs: sonuc.sureMs,
        sogumaSn,
      });

      // İlk delta istemciye aktıktan sonra akış koptuysa başka hedefe geçilemez (yanıt zaten başladı)
      if (sonuc.onaylandi) {
        genelSonuc = 'akis_koptu';
        break;
      }
    }

    // Zincir tükendiyse: OpenChamber Limit Failover'ı tetiklemek için 429 + Retry-After: 120 dön
    if (genelSonuc === 'basarisiz' && !istemciRes.writableEnded && !istemciRes.destroyed) {
      const retryAfterSn = this.yapilandirma.tukenmeRetryAfterSn;
      jsonHataGonder(
        istemciRes,
        429,
        {
          message: `Sanal model "${sanalModel}" için tüm yedek hedefler tükendi. ${retryAfterSn} sn sonra tekrar deneyin.`,
          type: 'rate_limit_exceeded',
          code: 'all_targets_exhausted',
          retry_after: retryAfterSn,
        },
        {
          'Retry-After': String(retryAfterSn),
        }
      );
    }

    this.gozlem.istekKaydet({
      zaman: new Date(this.saat()).toISOString(),
      istekId,
      sanalModel,
      akis,
      tahminiToken,
      sonuc: genelSonuc,
      secilenHedef,
      toplamSureMs: Date.now() - baslangicMs,
      denemeler,
    });
  }
}

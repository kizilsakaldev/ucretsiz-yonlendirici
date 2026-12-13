import crypto from 'node:crypto';
import { tahminiTokenHesapla } from './baglam.mjs';
import { GozlemYoneticisi } from './gozlem.mjs';
import { hedefeIstekGonder, istemciBasliklariniSuz } from './istekci.mjs';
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
    this.anahtarOkuyucu = secenekler.anahtarOkuyucu || undefined;
    /** @type {Map<string, {sanalModel: string, hedef: string, baslangic: number, hedefBaslangic: number, deneme: number}>} */
    this.aktifIstekler = new Map();
    this.saat = secenekler.saat || (() => Date.now());
    this.soguma = new SogumaYoneticisi(yapilandirma.soguma, this.saat);
    this.gozlem = new GozlemYoneticisi({
      logDosyasi: yapilandirma.logDosyasi,
      konsolLog: yapilandirma.konsolLog,
      konsolYazici: secenekler.konsolYazici,
      uyariYazici: secenekler.uyariYazici,
    });
    /** OpenCode oturum kimliği → sanal model (rol). Devirden sonra hangi zincire dönüleceğini bilmek için. */
    this.oturumRol = new Map();
    /** OpenCode devir eklentisinin son görüldüğü zaman (ms). 0: hiç görülmedi. */
    this.eklentiSonGorulme = 0;
  }

  /**
   * Bu hedefi yönlendirici değil OpenCode'un kendisi mi çalıştırmalı?
   * OpenCode Zen'in ücretsiz modelleri yalnız OpenCode'dan giden isteği kabul ettiği için `opencode`
   * sağlayıcısı her zaman devredilir; diğer hedefler `dogrudan: true` ile devredilebilir.
   * @param {Record<string, any>} hedef
   */
  static dogrudanMi(hedef) {
    return hedef.dogrudan === true || hedef.opencodeSaglayici === 'opencode' || hedef.saglayici === 'opencode';
  }

  /** Hedefin OpenCode'daki tam model kimliği (`saglayici/model`). */
  static opencodeModelKimligi(hedef) {
    return `${hedef.opencodeSaglayici || hedef.saglayici}/${hedef.model}`;
  }

  /** Eklenti açılışta ve her bildirimde çağırır. */
  eklentiGoruldu() {
    this.eklentiSonGorulme = this.saat();
  }

  /**
   * Devir yalnız istek OpenCode'dan geliyorsa ve eklenti son 24 saatte görüldüyse yapılır; yoksa hedef atlanır.
   * (Eklentisiz bir istemci devir cevabını anlamaz ve 120 sn boşuna bekler.)
   * @param {Record<string, string>} basliklar küçük harfli istemci başlıkları
   */
  devirAcikMi(basliklar) {
    const ua = String(basliklar['user-agent'] || '');
    return ua.startsWith('opencode/') && this.eklentiSonGorulme > 0 && this.saat() - this.eklentiSonGorulme < 24 * 3600_000;
  }

  /**
   * Eklenti, OpenCode'un doğrudan çalıştırdığı bir model düştüğünde çağırır: o hedef soğumaya alınır ve
   * oturum rolünün sanal modeline geri döner (yönlendirici zincire kaldığı yerden devam eder).
   * @param {{ oturum?: string, model: string, hataTuru?: string, retryAfterMs?: number | null }} bildirim
   * @returns {{ model: string, rol: string } | null}
   */
  devret(bildirim) {
    this.eklentiGoruldu();
    const modelKimligi = String(bildirim.model || '');
    let rol = bildirim.oturum ? this.oturumRol.get(bildirim.oturum) : undefined;
    if (!rol || !this.yapilandirma.modeller[rol]) {
      rol = Object.keys(this.yapilandirma.modeller).find((ad) => this.yapilandirma.modeller[ad].hedefler
        .some((h) => Yonlendirici.dogrudanMi(h) && Yonlendirici.opencodeModelKimligi(h) === modelKimligi));
    }
    if (!rol) return null;
    const hedef = this.yapilandirma.modeller[rol].hedefler
      .find((h) => Yonlendirici.opencodeModelKimligi(h) === modelKimligi);
    if (hedef) {
      const sureMs = this.soguma.hataKaydet(hedef.anahtar, {
        hataTuru: 'opencode_hatasi',
        retryAfterMs: bildirim.retryAfterMs ?? null,
      });
      this.gozlem.uyariYaz(
        `${rol} → ${modelKimligi} OpenCode'da düştü (${bildirim.hataTuru || 'hata'}) → ${Math.round(sureMs / 1000)} sn soğumaya alındı, zincire dönülüyor.`
      );
      // OpenCode Zen'in ücretsiz kotası hesap düzeyindedir: biri dolunca hepsi dolmuştur. Aynı sağlayıcının
      // tüm hedeflerini (her rolde) aynı süreyle soğumaya al; zincir boşuna tek tek denemeden sıradakine geçsin.
      if (bildirim.hataTuru === 'provider.free-limit') {
        const saglayici = hedef.opencodeSaglayici || hedef.saglayici;
        const anahtarlar = new Set();
        for (const m of Object.values(this.yapilandirma.modeller)) {
          for (const h of m.hedefler) {
            if ((h.opencodeSaglayici || h.saglayici) === saglayici && h.anahtar !== hedef.anahtar) anahtarlar.add(h.anahtar);
          }
        }
        for (const anahtar of anahtarlar) {
          if (!this.soguma.sogumadaMi(anahtar)) this.soguma.hataKaydet(anahtar, { hataTuru: 'kota_doldu', retryAfterMs: sureMs });
        }
        if (anahtarlar.size) {
          this.gozlem.uyariYaz(`${saglayici} ücretsiz kotası doldu → ${anahtarlar.size} hedef daha ${Math.round(sureMs / 1000)} sn soğumaya alındı.`);
        }
      }
    }
    return { model: `yerel-yonlendirici/${rol}`, rol };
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
   * Çalışırken yeni (doğrulanmış) yapılandırmaya geçer. Soğuma ve istatistikler korunur.
   * @param {Record<string, any>} yeni
   */
  yapilandirmaGuncelle(yeni) {
    this.yapilandirma = yeni;
  }

  /** Şu an süren istekler: hangi zincir, hangi gerçek model, ne kadar süredir. */
  aktifIstekleriAl() {
    const simdi = Date.now();
    return [...this.aktifIstekler.values()]
      .filter((a) => simdi - a.baslangic < 30 * 60_000)
      .map((a) => ({ ...a, toplamSn: Math.round((simdi - a.baslangic) / 1000), hedefSn: Math.round((simdi - a.hedefBaslangic) / 1000) }));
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
          const anahtarDurumu = apiAnahtariCoz(h, this.env, this.anahtarOkuyucu);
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
            opencodeSaglayici: h.opencodeSaglayici || null,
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
      opencodeEklentisi: {
        bagli: this.eklentiSonGorulme > 0 && this.saat() - this.eklentiSonGorulme < 24 * 3600_000,
        sonGorulme: this.eklentiSonGorulme ? new Date(this.eklentiSonGorulme).toISOString() : null,
      },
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
   * @param {Record<string, string | string[] | undefined>} [istemciBasliklari] Gelen istek başlıkları (kimlik başlıkları süzülüp iletilir).
   */
  async sohbetTamamlamaIsle(istemciGovdesi, istemciRes, iptalSinyali, istemciBasliklari = {}) {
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
    /** @type {'basarili' | 'basarisiz' | 'akis_koptu' | 'istemci_iptal' | 'devredildi'} */
    let genelSonuc = 'basarisiz';
    const gelenBasliklar = istemciBasliklariniSuz(istemciBasliklari);
    const oturumKimligi = gelenBasliklar['x-opencode-session-id'] || gelenBasliklar['x-session-id'] || null;
    if (oturumKimligi) {
      this.oturumRol.set(oturumKimligi, sanalModel);
      if (this.oturumRol.size > 5000) this.oturumRol.delete(this.oturumRol.keys().next().value);
    }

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

      // 1b. OpenCode'un kendisinin çalıştırması gereken hedef: sırası geldiyse oturumu ona devret
      if (Yonlendirici.dogrudanMi(hedef)) {
        const atla = (hataTuru, sogumaSn = 0) => denemeler.push({
          hedef: etiket, saglayici: hedef.saglayici, model: hedef.model,
          durum: 'atlandi', httpDurum: null, hataTuru, sureMs: 0, sogumaSn,
        });
        if (!this.devirAcikMi(gelenBasliklar)) {
          atla('eklenti_yok');
          continue;
        }
        if (this.soguma.sogumadaMi(hedef.anahtar)) {
          atla('sogumada', this.soguma.kalanSureMs(hedef.anahtar) / 1000);
          continue;
        }
        const yonlendir = Yonlendirici.opencodeModelKimligi(hedef);
        const retryAfterSn = this.yapilandirma.tukenmeRetryAfterSn;
        denemeler.push({
          hedef: etiket, saglayici: hedef.saglayici, model: hedef.model,
          durum: 'devredildi', httpDurum: 429, hataTuru: null, sureMs: 0, sogumaSn: 0,
        });
        secilenHedef = etiket;
        genelSonuc = 'devredildi';
        jsonHataGonder(
          istemciRes,
          429,
          {
            message: `Sıra OpenCode'un kendi çalıştıracağı modelde: ${yonlendir}. Oturum bu modele geçiriliyor.`,
            type: 'rate_limit_exceeded',
            code: 'opencode_devret',
            yonlendir,
            rol: sanalModel,
            retry_after: retryAfterSn,
          },
          { 'Retry-After': String(retryAfterSn) }
        );
        break;
      }

      // 2. API anahtarı ortam değişkeni kontrolü
      const anahtarBilgisi = apiAnahtariCoz(hedef, this.env, this.anahtarOkuyucu);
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
      const oncekiAktif = this.aktifIstekler.get(istekId);
      this.aktifIstekler.set(istekId, {
        sanalModel,
        hedef: etiket,
        baslangic: oncekiAktif ? oncekiAktif.baslangic : baslangicMs,
        hedefBaslangic: Date.now(),
        deneme: (oncekiAktif ? oncekiAktif.deneme : 0) + 1,
      });
      const sonuc = await hedefeIstekGonder({
        hedef,
        apiAnahtari: anahtarBilgisi.anahtar,
        sanalModel,
        istemciGovdesi,
        istemciBasliklari,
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

    this.aktifIstekler.delete(istekId);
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

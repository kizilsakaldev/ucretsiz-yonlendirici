import fs from 'node:fs';
import path from 'node:path';

const HATA_ETIKETLERI = {
  hiz_siniri: '429',
  istek_zaman_asimi: '408',
  cakisma: '409',
  sunucu_hatasi: '5xx',
  yapilandirma_hatasi: 'yapılandırma',
  eksik_anahtar: 'eksik-anahtar',
  ag_hatasi: 'ağ-hatası',
  tls_hatasi: 'tls-hatası',
  ttft_zaman_asimi: 'ttft-zaman-aşımı',
  bos_yanit: 'boş-200',
  gecersiz_yanit: 'geçersiz-200',
  saglayici_ici_hata: 'sağlayıcı-hatası',
  akis_koptu: 'akış-koptu',
  baglam_astim: 'bağlam-aştı',
  sogumada: 'soğumada',
  istemci_iptal: 'iptal',
  eklenti_yok: 'eklenti-yok',
  opencode_hatasi: 'opencode-hatası',
};

/**
 * Bir deneme sonucunu konsol satırı için kısa metne çevirir.
 * @param {Record<string, any>} deneme
 * @returns {string}
 */
function denemeOzetEtiketi(deneme) {
  if (deneme.durum === 'basarili') {
    return `${deneme.hedef} ✓`;
  }
  if (deneme.durum === 'devredildi') {
    return `${deneme.hedef} ⇢ OpenCode`;
  }
  if (deneme.durum === 'atlandi') {
    const neden = HATA_ETIKETLERI[deneme.hataTuru] || deneme.hataTuru || 'atlandı';
    return `${deneme.hedef} (${neden})`;
  }
  if (deneme.hataTuru === 'yapilandirma_hatasi' && deneme.httpDurum) {
    return `${deneme.hedef} ${deneme.httpDurum}(yapılandırma)`;
  }
  if (
    deneme.httpDurum
    && (deneme.hataTuru === 'hiz_siniri'
      || deneme.hataTuru === 'sunucu_hatasi'
      || deneme.hataTuru === 'istek_zaman_asimi'
      || deneme.hataTuru === 'cakisma'
      || deneme.hataTuru === 'http_hatasi')
  ) {
    return `${deneme.hedef} ${deneme.httpDurum}`;
  }
  const etiket = HATA_ETIKETLERI[deneme.hataTuru] || deneme.hataTuru || 'hata';
  return `${deneme.hedef} ${etiket}`;
}

/**
 * Konsolda video çekimine uygun, kısa ve okunur tek satır log biçimlendirir.
 * Örnek: "lead → nvidia/kimi 429 → unorouter/kimi ✓ 1.8 sn"
 *
 * @param {Record<string, any>} kayit
 * @returns {string}
 */
export function konsolSatiriBicimle(kayit) {
  const sureSn = (kayit.toplamSureMs / 1000).toFixed(1);
  const adimlar = kayit.denemeler.map(denemeOzetEtiketi);
  const zincir = [kayit.sanalModel, ...adimlar].join(' → ');

  if (kayit.sonuc === 'basarili') {
    return `${zincir} ${sureSn} sn`;
  }
  if (kayit.sonuc === 'akis_koptu') {
    return `${zincir} ✗ ${sureSn} sn`;
  }
  if (kayit.sonuc === 'istemci_iptal') {
    return `${zincir} [istemci iptal] ${sureSn} sn`;
  }
  if (kayit.sonuc === 'devredildi') {
    return `${zincir} (OpenCode'a devredildi) ${sureSn} sn`;
  }
  return `${zincir} ✗ 429(tükendi) ${sureSn} sn`;
}

/**
 * İstatistik toplama, gizlilik korumalı JSONL loglama ve konsol çıktısı yöneticisi.
 * Hiçbir zaman mesaj içeriği, istem metni, yanıt metni veya API anahtarı kaydetmez.
 */
export class GozlemYoneticisi {
  /**
   * @param {{
   *   logDosyasi?: string | null,
   *   konsolLog?: boolean,
   *   konsolYazici?: (satir: string) => void,
   *   uyariYazici?: (satir: string) => void
   * }} [secenekler]
   */
  constructor(secenekler = {}) {
    this.logDosyasi = secenekler.logDosyasi || null;
    this.konsolLog = secenekler.konsolLog !== false;
    this.konsolYazici = secenekler.konsolYazici || ((satir) => console.log(satir));
    this.uyariYazici = secenekler.uyariYazici || ((satir) => console.warn(satir));
    this.baslangicZamani = Date.now();
    this.logDiziniHazir = false;

    this.istatistik = {
      toplamIstek: 0,
      basariliIstek: 0,
      basarisizIstek: 0,
      akisKopmaIstek: 0,
      istemciIptalIstek: 0,
      gecisliBasari: 0,
      sanalModeller: {},
      hedefler: {},
    };
  }

  /**
   * @param {string} sanalModel
   */
  #modelIstatistigiAl(sanalModel) {
    if (!this.istatistik.sanalModeller[sanalModel]) {
      this.istatistik.sanalModeller[sanalModel] = {
        toplamIstek: 0,
        basarili: 0,
        basarisiz: 0,
        akisKoptu: 0,
        gecisliBasari: 0,
      };
    }
    return this.istatistik.sanalModeller[sanalModel];
  }

  /**
   * @param {string} hedefAdi
   */
  #hedefIstatistigiAl(hedefAdi) {
    if (!this.istatistik.hedefler[hedefAdi]) {
      this.istatistik.hedefler[hedefAdi] = {
        deneme: 0,
        basarili: 0,
        basarisiz: 0,
        atlandi: 0,
        toplamSureMs: 0,
        ortalamaSureMs: 0,
        hataDagilimi: {},
      };
    }
    return this.istatistik.hedefler[hedefAdi];
  }

  /**
   * Yapılandırma hatalarında (400/401/403/404 veya eksik anahtar) açık uyarı yazar.
   * @param {string} mesaj
   */
  uyariYaz(mesaj) {
    if (this.konsolLog) {
      this.uyariYazici(`[UYARI] ${mesaj}`);
    }
  }

  /**
   * Tamamlanan isteğin log kaydını işler (istatistik + JSONL + konsol).
   * @param {{
   *   zaman: string,
   *   istekId: string,
   *   sanalModel: string,
   *   akis: boolean,
   *   tahminiToken: number,
   *   sonuc: 'basarili' | 'basarisiz' | 'akis_koptu' | 'istemci_iptal',
   *   secilenHedef: string | null,
   *   toplamSureMs: number,
   *   denemeler: Array<{
   *     hedef: string,
   *     saglayici: string,
   *     model: string,
   *     durum: 'basarili' | 'basarisiz' | 'atlandi' | 'akis_koptu',
   *     httpDurum: number | null,
   *     hataTuru: string | null,
   *     sureMs: number,
   *     sogumaSn: number
   *   }>
   * }} kayit
   */
  /** Arayüz için son isteklerin kısa özetleri (yalnız meta veri). */
  sonIstekleriAl() {
    return [...(this.sonIstekler || [])].reverse();
  }

  istekKaydet(kayit) {
    // Gizlilik: yalnız izinli meta veri alanlarını tut
    const guvenliKayit = {
      zaman: kayit.zaman,
      istekId: kayit.istekId,
      sanalModel: kayit.sanalModel,
      akis: Boolean(kayit.akis),
      tahminiToken: kayit.tahminiToken,
      sonuc: kayit.sonuc,
      secilenHedef: kayit.secilenHedef || null,
      toplamSureMs: Math.round(kayit.toplamSureMs),
      denemeler: kayit.denemeler.map((d) => ({
        hedef: d.hedef,
        saglayici: d.saglayici,
        model: d.model,
        durum: d.durum,
        httpDurum: d.httpDurum ?? null,
        hataTuru: d.hataTuru ?? null,
        sureMs: Math.round(d.sureMs || 0),
        sogumaSn: Number(((d.sogumaSn || 0)).toFixed(1)),
      })),
    };

    this.sonIstekler = this.sonIstekler || [];
    this.sonIstekler.push({ zaman: guvenliKayit.zaman, sanalModel: guvenliKayit.sanalModel, sonuc: guvenliKayit.sonuc, satir: konsolSatiriBicimle(guvenliKayit) });
    if (this.sonIstekler.length > 40) this.sonIstekler.shift();

    // İstatistik güncelle
    this.istatistik.toplamIstek += 1;
    const modelIst = this.#modelIstatistigiAl(guvenliKayit.sanalModel);
    modelIst.toplamIstek += 1;

    const aktifDenemeSayisi = guvenliKayit.denemeler.filter((d) => d.durum !== 'atlandi').length;
    const atlamaVar = guvenliKayit.denemeler.some((d) => d.durum === 'atlandi');

    if (guvenliKayit.sonuc === 'basarili') {
      this.istatistik.basariliIstek += 1;
      modelIst.basarili += 1;
      if (aktifDenemeSayisi > 1 || atlamaVar) {
        this.istatistik.gecisliBasari += 1;
        modelIst.gecisliBasari += 1;
      }
    } else if (guvenliKayit.sonuc === 'akis_koptu') {
      this.istatistik.akisKopmaIstek += 1;
      modelIst.akisKoptu += 1;
    } else if (guvenliKayit.sonuc === 'istemci_iptal') {
      this.istatistik.istemciIptalIstek += 1;
    } else if (guvenliKayit.sonuc === 'devredildi') {
      this.istatistik.devirIstek = (this.istatistik.devirIstek || 0) + 1;
    } else {
      this.istatistik.basarisizIstek += 1;
      modelIst.basarisiz += 1;
    }

    for (const d of guvenliKayit.denemeler) {
      const hIst = this.#hedefIstatistigiAl(d.hedef);
      if (d.durum === 'atlandi') {
        hIst.atlandi += 1;
      } else {
        hIst.deneme += 1;
        hIst.toplamSureMs += d.sureMs;
        hIst.ortalamaSureMs = Math.round(hIst.toplamSureMs / hIst.deneme);
        if (d.durum === 'basarili') {
          hIst.basarili += 1;
        } else {
          hIst.basarisiz += 1;
        }
      }
      if (d.hataTuru) {
        hIst.hataDagilimi[d.hataTuru] = (hIst.hataDagilimi[d.hataTuru] || 0) + 1;
      }
    }

    // JSONL dosyasına yaz
    if (this.logDosyasi) {
      try {
        if (!this.logDiziniHazir) {
          fs.mkdirSync(path.dirname(this.logDosyasi), { recursive: true });
          this.logDiziniHazir = true;
        }
        fs.appendFileSync(this.logDosyasi, JSON.stringify(guvenliKayit) + '\n', 'utf8');
      } catch (err) {
        this.uyariYaz(`JSONL log yazılamadı (${this.logDosyasi}): ${err.message}`);
      }
    }

    // Konsola kısa özet yaz
    if (this.konsolLog) {
      this.konsolYazici(konsolSatiriBicimle(guvenliKayit));
    }
  }

  /**
   * `/istatistik` uç noktası için özet nesnesi döndürür.
   */
  istatistikOzeti() {
    return {
      calismaSuresiSn: Math.floor((Date.now() - this.baslangicZamani) / 1000),
      ...this.istatistik,
    };
  }
}

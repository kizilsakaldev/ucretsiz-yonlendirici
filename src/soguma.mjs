/**
 * HTTP Retry-After başlığını (saniye veya HTTP tarihi) milisaniye olarak ayrıştırır.
 * @param {string | number | undefined | null} baslik
 * @param {number} [simdiMs]
 * @returns {number | null}
 */
export function retryAfterAyristir(baslik, simdiMs = Date.now()) {
  if (baslik === undefined || baslik === null) return null;
  const metin = String(baslik).trim();
  if (!metin) return null;

  if (/^\d+(\.\d+)?$/.test(metin)) {
    const saniye = Number(metin);
    if (Number.isFinite(saniye) && saniye >= 0) {
      return Math.round(saniye * 1000);
    }
  }

  const tarihMs = Date.parse(metin);
  if (Number.isFinite(tarihMs)) {
    const fark = tarihMs - simdiMs;
    return fark > 0 ? fark : 0;
  }

  return null;
}

/**
 * Hedef bazlı bellek içi soğuma (circuit breaker / exponential backoff) yöneticisi.
 */
export class SogumaYoneticisi {
  /**
   * @param {{
   *   baslangicMs: number,
   *   maksimumMs: number,
   *   yapilandirmaHatasiMs: number,
   *   maxRetryAfterMs: number
   * }} ayarlar
   * @param {() => number} [saat]
   */
  constructor(ayarlar, saat = () => Date.now()) {
    this.ayarlar = ayarlar;
    this.saat = saat;
    /** @type {Map<string, {
     *   bitisMs: number,
     *   ardisikHata: number,
     *   sonHataTuru: string | null,
     *   sonHttpDurum: number | null,
     *   sonHataZamani: string | null,
     *   sonBasariZamani: string | null
     * }>} */
    this.durumlar = new Map();
  }

  /**
   * @param {string} anahtar
   */
  #kayitAl(anahtar) {
    let kayit = this.durumlar.get(anahtar);
    if (!kayit) {
      kayit = {
        bitisMs: 0,
        ardisikHata: 0,
        sonHataTuru: null,
        sonHttpDurum: null,
        sonHataZamani: null,
        sonBasariZamani: null,
      };
      this.durumlar.set(anahtar, kayit);
    }
    return kayit;
  }

  /**
   * Hedef şu anda soğumada mı?
   * @param {string} anahtar
   * @returns {boolean}
   */
  sogumadaMi(anahtar) {
    const kayit = this.durumlar.get(anahtar);
    if (!kayit) return false;
    return kayit.bitisMs > this.saat();
  }

  /**
   * Hedefin kalan soğuma süresi (ms).
   * @param {string} anahtar
   * @returns {number}
   */
  kalanSureMs(anahtar) {
    const kayit = this.durumlar.get(anahtar);
    if (!kayit) return 0;
    return Math.max(0, kayit.bitisMs - this.saat());
  }

  /**
   * Hedef başarılı olduğunda ardışık hata sayacını ve soğumayı sıfırlar.
   * @param {string} anahtar
   */
  basariKaydet(anahtar) {
    const simdi = this.saat();
    const kayit = this.#kayitAl(anahtar);
    kayit.bitisMs = 0;
    kayit.ardisikHata = 0;
    kayit.sonBasariZamani = new Date(simdi).toISOString();
  }

  /**
   * Hedef başarısız olduğunda uygun soğuma süresini hesaplar ve kaydeder.
   * @param {string} anahtar
   * @param {{
   *   hataTuru: string,
   *   httpDurum?: number | null,
   *   retryAfterMs?: number | null,
   *   yapilandirmaHatasi?: boolean
   * }} bilgi
   * @returns {number} Uygulanan soğuma süresi (ms)
   */
  hataKaydet(anahtar, bilgi) {
    const simdi = this.saat();
    const kayit = this.#kayitAl(anahtar);
    kayit.ardisikHata += 1;
    kayit.sonHataTuru = bilgi.hataTuru;
    kayit.sonHttpDurum = bilgi.httpDurum ?? null;
    kayit.sonHataZamani = new Date(simdi).toISOString();

    let sureMs;
    if (bilgi.yapilandirmaHatasi) {
      sureMs = this.ayarlar.yapilandirmaHatasiMs;
    } else if (typeof bilgi.retryAfterMs === 'number' && Number.isFinite(bilgi.retryAfterMs) && bilgi.retryAfterMs > 0) {
      sureMs = Math.min(bilgi.retryAfterMs, this.ayarlar.maxRetryAfterMs);
    } else {
      const ussel = this.ayarlar.baslangicMs * (2 ** Math.max(0, kayit.ardisikHata - 1));
      sureMs = Math.min(ussel, this.ayarlar.maksimumMs);
    }

    kayit.bitisMs = simdi + sureMs;
    return sureMs;
  }

  /**
   * `/saglik` uç noktası için hedef soğuma özeti döndürür.
   * @param {string} anahtar
   */
  durumOzeti(anahtar) {
    const simdi = this.saat();
    const kayit = this.durumlar.get(anahtar);
    if (!kayit) {
      return {
        sogumada: false,
        kalanSogumaSn: 0,
        ardisikHata: 0,
        sonHataTuru: null,
        sonHttpDurum: null,
        sonHataZamani: null,
        sonBasariZamani: null,
      };
    }
    const kalanMs = Math.max(0, kayit.bitisMs - simdi);
    return {
      sogumada: kalanMs > 0,
      kalanSogumaSn: Number((kalanMs / 1000).toFixed(1)),
      ardisikHata: kayit.ardisikHata,
      sonHataTuru: kayit.sonHataTuru,
      sonHttpDurum: kayit.sonHttpDurum,
      sonHataZamani: kayit.sonHataZamani,
      sonBasariZamani: kayit.sonBasariZamani,
    };
  }
}

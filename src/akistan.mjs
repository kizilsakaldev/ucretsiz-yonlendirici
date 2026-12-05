/**
 * Bir stream SSE delta nesnesinin istemciye aktarılmaya değer "ilk anlamlı parça"
 * içerip içermediğini kontrol eder.
 *
 * Boş string (`""`), yalnız boşluk, `null` veya yalnız `role: "assistant"` içeren
 * başlangıç parçaları anlamlı sayılmaz; bunlar ilk anlamlı parça gelene kadar
 * tamponda tutulur.
 *
 * @param {Record<string, any>} parca
 * @returns {boolean}
 */
export function anlamliDeltaVarMi(parca) {
  if (!parca || typeof parca !== 'object' || !Array.isArray(parca.choices)) {
    return false;
  }
  for (const secim of parca.choices) {
    const delta = secim?.delta;
    if (!delta || typeof delta !== 'object') continue;

    if (typeof delta.content === 'string' && delta.content.trim().length > 0) {
      return true;
    }
    if (typeof delta.reasoning === 'string' && delta.reasoning.trim().length > 0) {
      return true;
    }
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.trim().length > 0) {
      return true;
    }
    if (typeof delta.refusal === 'string' && delta.refusal.trim().length > 0) {
      return true;
    }
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
      return true;
    }
    if (delta.function_call && typeof delta.function_call === 'object') {
      return true;
    }
  }
  return false;
}

/**
 * Bir SSE parçasında sonlandırma nedeni (`finish_reason`) bulunup bulunmadığını kontrol eder.
 * @param {Record<string, any>} parca
 * @returns {boolean}
 */
export function bitisNedeniVarMi(parca) {
  if (!parca || typeof parca !== 'object' || !Array.isArray(parca.choices)) {
    return false;
  }
  return parca.choices.some((c) => typeof c?.finish_reason === 'string' && c.finish_reason.length > 0);
}

/**
 * Stream olmayan OpenAI chat completion yanıtında anlamlı içerik veya araç çağrısı
 * olup olmadığını kontrol eder.
 *
 * @param {Record<string, any>} govde
 * @returns {{ gecerli: boolean, hataTuru?: string, mesaj?: string }}
 */
export function streamOlmayanYanitKontrol(govde) {
  if (!govde || typeof govde !== 'object') {
    return { gecerli: false, hataTuru: 'gecersiz_yanit', mesaj: 'JSON nesnesi bekleniyordu.' };
  }

  if (govde.error && (!Array.isArray(govde.choices) || govde.choices.length === 0)) {
    const hataMesaji = typeof govde.error === 'string'
      ? govde.error
      : govde.error?.message || 'Üst sağlayıcı 200 içinde hata nesnesi döndürdü.';
    return { gecerli: false, hataTuru: 'saglayici_ici_hata', mesaj: hataMesaji };
  }

  if (!Array.isArray(govde.choices) || govde.choices.length === 0) {
    return { gecerli: false, hataTuru: 'bos_yanit', mesaj: 'choices dizisi boş.' };
  }

  for (const secim of govde.choices) {
    const mesaj = secim?.message;
    if (!mesaj || typeof mesaj !== 'object') continue;

    if (typeof mesaj.content === 'string' && mesaj.content.trim().length > 0) {
      return { gecerli: true };
    }
    if (Array.isArray(mesaj.content) && mesaj.content.length > 0) {
      const metinVar = mesaj.content.some(
        (p) => (typeof p === 'string' && p.trim().length > 0)
          || (p && typeof p === 'object' && typeof p.text === 'string' && p.text.trim().length > 0)
      );
      if (metinVar) return { gecerli: true };
    }
    if (Array.isArray(mesaj.tool_calls) && mesaj.tool_calls.length > 0) {
      return { gecerli: true };
    }
    if (mesaj.function_call && typeof mesaj.function_call === 'object') {
      return { gecerli: true };
    }
    if (typeof mesaj.refusal === 'string' && mesaj.refusal.trim().length > 0) {
      return { gecerli: true };
    }
  }

  return { gecerli: false, hataTuru: 'bos_yanit', mesaj: 'Yanıt ne metin ne de araç çağrısı içeriyor.' };
}

/**
 * OpenAI yanıt nesnesinin `model` alanını istemcinin istediği sanal model adıyla değiştirir.
 * @param {Record<string, any>} nesne
 * @param {string} sanalModel
 * @returns {Record<string, any>}
 */
export function modelAlaniYenidenYaz(nesne, sanalModel) {
  if (!nesne || typeof nesne !== 'object') return nesne;
  return { ...nesne, model: sanalModel };
}

/**
 * Artımlı (incremental) SSE blok ayrıştırıcısı.
 * `\n\n` ve `\r\n\r\n` ile ayrılan SSE olaylarını parça parça toplar.
 */
export class SseAyristirici {
  constructor() {
    this.tampon = '';
  }

  /**
   * Yeni metin parçasını besler ve tamamlanmış olayların `data` yüklerini döndürür.
   * @param {string} metin
   * @returns {Array<{ tur: 'done' | 'data' | 'yorum', veri?: string }>}
   */
  besle(metin) {
    this.tampon += metin;
    const sonuclar = [];

    while (true) {
      const eslesme = /\r?\n\r?\n/.exec(this.tampon);
      if (!eslesme) break;

      const blok = this.tampon.slice(0, eslesme.index);
      this.tampon = this.tampon.slice(eslesme.index + eslesme[0].length);
      const olay = this.#blokCoz(blok);
      if (olay) sonuclar.push(olay);
    }

    return sonuclar;
  }

  /**
   * Akış sonunda tamponda kalan yarım bloğu çözer.
   * @returns {Array<{ tur: 'done' | 'data' | 'yorum', veri?: string }>}
   */
  bitir() {
    if (!this.tampon.trim()) {
      this.tampon = '';
      return [];
    }
    const blok = this.tampon;
    this.tampon = '';
    const olay = this.#blokCoz(blok);
    return olay ? [olay] : [];
  }

  /**
   * @param {string} blok
   * @returns {{ tur: 'done' | 'data' | 'yorum', veri?: string } | null}
   */
  #blokCoz(blok) {
    const satirlar = blok.split(/\r?\n/);
    const veriSatirlari = [];
    let sadeceYorum = true;

    for (const satir of satirlar) {
      if (!satir) continue;
      if (satir.startsWith(':')) continue;
      sadeceYorum = false;
      if (satir.startsWith('data:')) {
        const icerik = satir.slice(5);
        veriSatirlari.push(icerik.startsWith(' ') ? icerik.slice(1) : icerik);
      }
    }

    if (veriSatirlari.length === 0) {
      return sadeceYorum ? { tur: 'yorum' } : null;
    }

    const veri = veriSatirlari.join('\n').trim();
    if (veri === '[DONE]') {
      return { tur: 'done' };
    }
    return { tur: 'data', veri };
  }
}

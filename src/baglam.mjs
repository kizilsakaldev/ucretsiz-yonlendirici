const KARAKTER_BOLU_TOKEN = 3.5;
const MESAJ_BASI_EK_TOKEN = 4;
const GORSEL_PARCA_TOKEN = 256;

/**
 * Bir değerin tahmini karakter uzunluğunu hesaplar.
 * @param {unknown} deger
 * @returns {{ karakter: number, gorselToken: number }}
 */
function parcaOlc(deger) {
  if (typeof deger === 'string') {
    return { karakter: deger.length, gorselToken: 0 };
  }
  if (!deger || typeof deger !== 'object') {
    return { karakter: 0, gorselToken: 0 };
  }
  if (Array.isArray(deger)) {
    let karakter = 0;
    let gorselToken = 0;
    for (const oge of deger) {
      const alt = parcaOlc(oge);
      karakter += alt.karakter;
      gorselToken += alt.gorselToken;
    }
    return { karakter, gorselToken };
  }

  const obj = /** @type {Record<string, any>} */ (deger);
  if (obj.type === 'image_url' || obj.type === 'input_image') {
    return { karakter: 0, gorselToken: GORSEL_PARCA_TOKEN };
  }
  if (obj.type === 'text' && typeof obj.text === 'string') {
    return { karakter: obj.text.length, gorselToken: 0 };
  }

  try {
    return { karakter: JSON.stringify(obj).length, gorselToken: 0 };
  } catch {
    return { karakter: 0, gorselToken: 0 };
  }
}

/**
 * OpenAI chat/completions isteği için yaklaşık girdi token sayısını hesaplar.
 * Bağımlılık kullanmadan Türkçe ve kod ağırlıklı metinler için ~3.5 karakter/token
 * katsayısı ve mesaj/araç ek yükü uygular.
 *
 * @param {Record<string, any>} istekGovdesi
 * @returns {number}
 */
export function tahminiTokenHesapla(istekGovdesi) {
  if (!istekGovdesi || typeof istekGovdesi !== 'object') return 0;

  let toplamKarakter = 0;
  let toplamEkToken = 0;

  if (Array.isArray(istekGovdesi.messages)) {
    for (const mesaj of istekGovdesi.messages) {
      if (!mesaj || typeof mesaj !== 'object') continue;
      toplamEkToken += MESAJ_BASI_EK_TOKEN;

      if (typeof mesaj.role === 'string') toplamKarakter += mesaj.role.length;
      if (typeof mesaj.name === 'string') toplamKarakter += mesaj.name.length;
      if (typeof mesaj.tool_call_id === 'string') toplamKarakter += mesaj.tool_call_id.length;

      if (mesaj.content !== undefined && mesaj.content !== null) {
        const olcum = parcaOlc(mesaj.content);
        toplamKarakter += olcum.karakter;
        toplamEkToken += olcum.gorselToken;
      }

      if (Array.isArray(mesaj.tool_calls)) {
        const olcum = parcaOlc(mesaj.tool_calls);
        toplamKarakter += olcum.karakter;
        toplamEkToken += olcum.gorselToken;
      }

      if (mesaj.function_call && typeof mesaj.function_call === 'object') {
        const olcum = parcaOlc(mesaj.function_call);
        toplamKarakter += olcum.karakter;
      }
    }
  }

  if (Array.isArray(istekGovdesi.tools) && istekGovdesi.tools.length > 0) {
    const olcum = parcaOlc(istekGovdesi.tools);
    toplamKarakter += olcum.karakter;
  }

  if (istekGovdesi.tool_choice && typeof istekGovdesi.tool_choice === 'object') {
    const olcum = parcaOlc(istekGovdesi.tool_choice);
    toplamKarakter += olcum.karakter;
  }

  return Math.ceil(toplamKarakter / KARAKTER_BOLU_TOKEN) + toplamEkToken;
}

// Ücretsiz Yönlendirici · OpenCode devir eklentisi
//
// Sıralama yönlendiricinin arayüzünde yapılır. Zincirde sıra OpenCode'un kendisinin çalıştırması gereken bir
// modele (OpenCode Zen'in ücretsiz modelleri ya da "doğrudan" işaretli bir hedef) gelince yönlendirici
// isteği göndermez, "opencode_devret" koduyla bu modeli söyler. Bu eklenti oturumu o modele geçirir; istek artık
// OpenCode'un kendisinden gider. O model düşerse eklenti yönlendiriciye haber verir, model soğumaya alınır ve
// oturum rolün zincirine (yerel-yonlendirici/<rol>) geri döner.
//
// Yapı OpenChamber'ın kendi limit-failover eklentisiyle aynıdır: OpenCode başarısız her denemede `retry`
// kancasını çağırır, eklenti `session.switchModel` ile modeli değiştirip denemeyi hemen tekrarlatır.

const ADRES = (process.env.UCRETSIZ_YONLENDIRICI_ADRES || "http://127.0.0.1:43100").replace(/\/$/, "")
const SAGLAYICI = "yerel-yonlendirici"
const NABIZ_MS = 30 * 60_000

const yonlendiriciyeSor = (yol, govde = {}) =>
  fetch(ADRES + yol, {
    method: "POST",
    // Yönlendiricinin yerel kontrol uçları yalnız bu başlıkla gelen isteği kabul eder.
    headers: { "content-type": "application/json", "x-yonlendirici": "arayuz" },
    body: JSON.stringify(govde),
    signal: AbortSignal.timeout(5_000),
  })
    .then((cevap) => (cevap.ok ? cevap.json() : null))
    .catch(() => null)

/** "saglayici/model" → { providerID, id } (model kimliğinde de "/" olabilir). */
const modelAyir = (metin) => {
  const i = metin.indexOf("/")
  return i > 0 ? { providerID: metin.slice(0, i), id: metin.slice(i + 1) } : null
}

/** Yönlendiricinin hata gövdesi: { error: { code, yonlendir, rol } }. */
const hataGovdesi = (event) => {
  const ham = event.error?.response?.body
  try {
    const veri = typeof ham === "string" ? JSON.parse(ham) : ham
    return veri?.error ?? veri ?? null
  } catch {
    return null
  }
}

export default {
  id: "ucretsiz-yonlendirici-devir",
  setup: async (ctx) => {
    await yonlendiriciyeSor("/api/eklenti/merhaba")
    const nabiz = setInterval(() => yonlendiriciyeSor("/api/eklenti/merhaba"), NABIZ_MS)
    nabiz.unref?.()

    await ctx.session.hook("retry", async (event) => {
      try {
        const model = event.model
        if (!model?.providerID || !model?.id) return

        // 1. Yönlendirici sırayı OpenCode'a devretti: oturumu söylenen modele geçir.
        if (model.providerID === SAGLAYICI) {
          const govde = hataGovdesi(event)
          if (govde?.code !== "opencode_devret" || typeof govde.yonlendir !== "string") return
          const hedef = modelAyir(govde.yonlendir)
          if (!hedef) return
          await ctx.session.switchModel({ sessionID: event.sessionID, model: hedef })
          event.decision = { retry: true, delay: 0 }
          return
        }

        // 2. OpenCode'un doğrudan çalıştırdığı model düştü: yönlendirici bu modeli bir zincirde tanıyorsa
        //    modeli soğumaya alır ve oturumu o rolün zincirine geri döndürür.
        const tur = String(event.error?.type || "")
        if (!tur.startsWith("provider.")) return
        const cevap = await yonlendiriciyeSor("/api/eklenti/devret", {
          oturum: event.sessionID,
          model: `${model.providerID}/${model.id}`,
          hataTuru: tur,
          retryAfterMs: Number.isFinite(event.error?.retryAfterMs) ? event.error.retryAfterMs : null,
        })
        if (!cevap?.tamam || typeof cevap.model !== "string") return
        const geri = modelAyir(cevap.model)
        if (!geri) return
        await ctx.session.switchModel({ sessionID: event.sessionID, model: geri })
        event.decision = { retry: true, delay: 0 }
      } catch {
        // Yönlendiriciye ulaşılamazsa ya da model değişmezse OpenCode'un kendi kararı geçerli kalır.
      }
    })
  },
}

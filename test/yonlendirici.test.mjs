import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sunucuOlustur } from '../src/sunucu.mjs';
import {
  akisKopmaGonder,
  aracCagrisiGonder,
  bos200Gonder,
  metinYanitiGonder,
  sahteSaglayiciBaslat,
} from './yardimci/sahte-saglayici.mjs';

/**
 * SSE gövdesini `data:` olaylarına ayırır.
 * @param {string} metin
 */
function sseOlaylariniCoz(metin) {
  const bloklar = metin.split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0);
  const olaylar = [];
  for (const blok of bloklar) {
    const dataSatir = blok
      .split(/\r?\n/)
      .filter((s) => s.startsWith('data:'))
      .map((s) => s.slice(5).trim())
      .join('\n');
    if (!dataSatir) continue;
    if (dataSatir === '[DONE]') {
      olaylar.push({ done: true });
    } else {
      olaylar.push({ done: false, veri: JSON.parse(dataSatir) });
    }
  }
  return olaylar;
}

/**
 * Testler için hızlı soğuma ve zaman aşımı ayarlı yönlendirici başlatır.
 */
async function testYonlendiriciBaslat(modeller, ek = {}) {
  const konsolSatirlari = [];
  const uyariSatirlari = [];
  const ornek = sunucuOlustur(
    {
      sunucu: { host: '127.0.0.1', port: 0 },
      zamanAsimi: {
        ttftMs: ek.ttftMs ?? 250,
        akisBostaMs: ek.akisBostaMs ?? 500,
        toplamIstekMs: ek.toplamIstekMs ?? 1500,
      },
      soguma: {
        baslangicMs: ek.baslangicMs ?? 200,
        maksimumMs: ek.maksimumMs ?? Math.max(2000, (ek.baslangicMs ?? 200) * 8),
        yapilandirmaHatasiMs: ek.yapilandirmaHatasiMs ?? 5000,
      },
      tukenmeRetryAfterSn: ek.tukenmeRetryAfterSn ?? 120,
      logDosyasi: ek.logDosyasi ?? null,
      konsolLog: true,
      modeller,
    },
    {
      env: ek.env ?? {
        ANAHTAR_1: 'gizli-test-anahtari-1111',
        ANAHTAR_2: 'gizli-test-anahtari-2222',
        ANAHTAR_3: 'gizli-test-anahtari-3333',
      },
      saat: ek.saat,
      konsolYazici: (s) => konsolSatirlari.push(s),
      uyariYazici: (s) => uyariSatirlari.push(s),
    }
  );
  const bilgi = await ornek.baslat();
  return {
    ...ornek,
    ...bilgi,
    konsolSatirlari,
    uyariSatirlari,
  };
}

async function sohbetIstegi(url, govde, ekBasliklar = {}) {
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ekBasliklar },
    body: JSON.stringify(govde),
  });
  const metin = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    metin,
    json: () => JSON.parse(metin),
  };
}

describe('Ücretsiz Yönlendirici Entegrasyon Testleri (Yalnız Yerel Sahte Sağlayıcılar)', () => {

  it('istemcinin kimlik başlıklarını (User-Agent, x-opencode-*) iletir; Authorization ve cookie sızdırmaz', async () => {
    const s1 = await sahteSaglayiciBaslat({
      ad: 'kimlik',
      isleyici: ({ res, govde }) => metinYanitiGonder(res, { model: govde.model, stream: false, metin: 'ok' }),
    });
    const y = await testYonlendiriciBaslat({
      lead: {
        hedefler: [{ saglayici: 'nvidia', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'kimi-k3.1-pro', maxBaglam: 1000000 }],
      },
    });
    try {
      const cevap = await sohbetIstegi(
        y.url,
        { model: 'lead', stream: false, messages: [{ role: 'user', content: 'Selam' }] },
        {
          'User-Agent': 'opencode/1.19.4 test',
          'x-opencode-session': 'ses_test',
          'x-opencode-project': 'proje_test',
          'x-opencode-client': 'openchamber',
          'x-session-affinity': 'aff_test',
          Authorization: 'Bearer istemcinin-anahtari-SIZMAMALI',
          Cookie: 'oturum=gizli',
        }
      );
      assert.equal(cevap.status, 200);
      const b = s1.alinanIstekler[0].basliklar;
      assert.equal(b['user-agent'], 'opencode/1.19.4 test');
      assert.equal(b['x-opencode-session'], 'ses_test');
      assert.equal(b['x-opencode-project'], 'proje_test');
      assert.equal(b['x-opencode-client'], 'openchamber');
      assert.equal(b['x-session-affinity'], 'aff_test');
      // Yukarıya yalnız yönlendiricinin kendi sağlayıcı anahtarı gider; istemcinin anahtarı ve cookie gitmez.
      assert.equal(b.authorization, 'Bearer gizli-test-anahtari-1111');
      assert.equal(b.cookie, undefined);
    } finally {
      await y.kapat();
      await s1.kapat();
    }
  });
  it('GET /v1/models, /saglik ve /istatistik uç noktaları beklenen biçimde döner', async () => {
    const s1 = await sahteSaglayiciBaslat({
      ad: 'saglam',
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Merhaba!',
      }),
    });

    const y = await testYonlendiriciBaslat(
      {
        lead: {
          aciklama: 'Orkestratör',
          hedefler: [
            { saglayici: 'nvidia', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'kimi-k3.1-pro', maxBaglam: 1000000 },
          ],
        },
        'isci-hizli': {
          hedefler: [
            { saglayici: 'unorouter', baseURL: s1.baseURL, apiKeyEnv: 'OLMAYAN_ANAHTAR', model: 'hizli:free' },
          ],
        },
      }
    );

    try {
      const modelsRes = await fetch(`${y.url}/v1/models`);
      assert.equal(modelsRes.status, 200);
      const modelsJson = await modelsRes.json();
      assert.equal(modelsJson.object, 'list');
      assert.deepEqual(modelsJson.data.map((m) => m.id), ['lead', 'isci-hizli']);

      const saglikRes = await fetch(`${y.url}/saglik`);
      assert.equal(saglikRes.status, 200);
      const saglikJson = await saglikRes.json();
      assert.equal(saglikJson.durum, 'ok');
      assert.equal(saglikJson.modeller.lead.hedefler[0].durum, 'hazir');
      assert.equal(saglikJson.modeller['isci-hizli'].hedefler[0].durum, 'eksik_anahtar');

      const cevap = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: false,
        messages: [{ role: 'user', content: 'Selam' }],
      });
      assert.equal(cevap.status, 200);
      const body = cevap.json();
      assert.equal(body.model, 'lead');
      assert.equal(body.choices[0].message.content, 'Merhaba!');

      // Authorization başlığı ortam değişkeninden doğru gönderildi
      assert.equal(s1.alinanIstekler[0].basliklar.authorization, 'Bearer gizli-test-anahtari-1111');

      const istRes = await fetch(`${y.url}/istatistik`);
      assert.equal(istRes.status, 200);
      const ist = await istRes.json();
      assert.equal(ist.toplamIstek, 1);
      assert.equal(ist.basariliIstek, 1);
      assert.equal(ist.sanalModeller.lead.basarili, 1);
    } finally {
      await y.kapat();
      await s1.kapat();
    }
  });

  it('429 (kısa Retry-After: 5 ve uzun Retry-After: 120): hem stream hem stream olmayan geçiş yapar', async () => {
    let mod = 'kisa';
    const s429 = await sahteSaglayiciBaslat({
      ad: 'limitli',
      isleyici: ({ res }) => {
        const ra = mod === 'kisa' ? '5' : '120';
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': ra });
        res.end(JSON.stringify({ error: { message: 'rate limit', retry_after: Number(ra) } }));
      },
    });
    const sYedek = await sahteSaglayiciBaslat({
      ad: 'yedek',
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Yedek yanıtı başarılı',
        onBosDelta: true,
      }),
    });

    const y = await testYonlendiriciBaslat({
      lead: {
        hedefler: [
          { saglayici: 'nvidia', baseURL: s429.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'kimi' },
          { saglayici: 'unorouter', baseURL: sYedek.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'kimi-yedek' },
        ],
      },
    });

    try {
      // Kısa 429 (Retry-After: 5) + stream: true
      const streamRes = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'Test stream' }],
      });
      assert.equal(streamRes.status, 200);
      assert.match(streamRes.headers.get('content-type') || '', /text\/event-stream/);
      const olaylar = sseOlaylariniCoz(streamRes.metin);
      assert.equal(olaylar.at(-1).done, true);
      const veriOlaylari = olaylar.filter((o) => !o.done);
      // Tüm SSE parçalarında model adı sanal adla ('lead') yeniden yazılmalı
      for (const o of veriOlaylari) {
        assert.equal(o.veri.model, 'lead');
      }
      const tamMetin = veriOlaylari.map((o) => o.veri.choices?.[0]?.delta?.content || '').join('');
      assert.equal(tamMetin, 'Yedek yanıtı başarılı');
      assert.match(y.konsolSatirlari[0], /^lead → nvidia\/kimi 429 → unorouter\/kimi-yedek ✓ \d+\.\d sn$/);

      // Sağlık uç noktasında 429 hedefi ~5 sn soğumada görünmeli
      const saglik = await (await fetch(`${y.url}/saglik`)).json();
      assert.equal(saglik.modeller.lead.hedefler[0].durum, 'sogumada');
      assert.ok(saglik.modeller.lead.hedefler[0].kalanSogumaSn > 1);
      assert.ok(saglik.modeller.lead.hedefler[0].kalanSogumaSn <= 5);
    } finally {
      await y.kapat();
      await s429.kapat();
      await sYedek.kapat();
    }

    // Uzun 429 (Retry-After: 120) + stream: false
    mod = 'uzun';
    const s429b = await sahteSaglayiciBaslat({
      isleyici: ({ res }) => {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '120' });
        res.end(JSON.stringify({ error: { message: 'rate limit 120s' } }));
      },
    });
    const sYedekB = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Stream dışı yedek OK',
      }),
    });
    const y2 = await testYonlendiriciBaslat({
      lead: {
        hedefler: [
          { saglayici: 'p1', baseURL: s429b.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
          { saglayici: 'p2', baseURL: sYedekB.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
        ],
      },
    });
    try {
      const r = await sohbetIstegi(y2.url, {
        model: 'lead',
        stream: false,
        messages: [{ role: 'user', content: 'Merhaba' }],
      });
      assert.equal(r.status, 200);
      assert.equal(r.json().model, 'lead');
      assert.equal(r.json().choices[0].message.content, 'Stream dışı yedek OK');
    } finally {
      await y2.kapat();
      await s429b.kapat();
      await sYedekB.kapat();
    }
  });

  it('408, 409, 500, 502, 503, 504 durum kodlarında sıradaki hedefe geçer', async () => {
    const hataKodlari = [408, 409, 500, 502, 503, 504];

    for (const kod of hataKodlari) {
      const sBozuk = await sahteSaglayiciBaslat({
        isleyici: ({ res }) => {
          res.writeHead(kod, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `Hata ${kod}` } }));
        },
      });
      const sSaglam = await sahteSaglayiciBaslat({
        isleyici: ({ res, govde }) => metinYanitiGonder(res, {
          model: govde.model,
          stream: Boolean(govde.stream),
          metin: `Kurtarıldı-${kod}`,
        }),
      });
      const y = await testYonlendiriciBaslat({
        lead: {
          hedefler: [
            { saglayici: 'bozuk', baseURL: sBozuk.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            { saglayici: 'saglam', baseURL: sSaglam.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          ],
        },
      });

      try {
        const r = await sohbetIstegi(y.url, {
          model: 'lead',
          stream: false,
          messages: [{ role: 'user', content: `Kod ${kod}` }],
        });
        assert.equal(r.status, 200, `HTTP ${kod} geçişi başarısız`);
        assert.equal(r.json().choices[0].message.content, `Kurtarıldı-${kod}`);
      } finally {
        await y.kapat();
        await sBozuk.kapat();
        await sSaglam.kapat();
      }
    }
  });

  it('Ağ/bağlantı hatası (kapalı port) ve TLS sertifika hatasında sıradaki hedefe geçer', async () => {
    // 1) Ölü port (başlatıp hemen kapat)
    const olu = await sahteSaglayiciBaslat({ isleyici: () => {} });
    const oluBaseURL = olu.baseURL;
    await olu.kapat();

    // 2) Kendinden imzalı HTTPS (TLS doğrulama hatası)
    const tlsBozuk = await sahteSaglayiciBaslat({
      tls: true,
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'TLS geçmemeli',
      }),
    });

    // 3) Sağlam hedef
    const saglam = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Ağ ve TLS sonrası kurtarıldı',
      }),
    });

    const y = await testYonlendiriciBaslat({
      lead: {
        hedefler: [
          { saglayici: 'olu', baseURL: oluBaseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
          { saglayici: 'tls-bozuk', baseURL: tlsBozuk.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          { saglayici: 'saglam', baseURL: saglam.baseURL, apiKeyEnv: 'ANAHTAR_3', model: 'm3' },
        ],
      },
    });

    try {
      const r = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'Ağ ve TLS testi' }],
      });
      assert.equal(r.status, 200);
      const olaylar = sseOlaylariniCoz(r.metin);
      const metin = olaylar.filter((o) => !o.done).map((o) => o.veri.choices?.[0]?.delta?.content || '').join('');
      assert.equal(metin, 'Ağ ve TLS sonrası kurtarıldı');

      const ist = await (await fetch(`${y.url}/istatistik`)).json();
      assert.equal(ist.hedefler['olu/m1'].hataDagilimi.ag_hatasi, 1);
      assert.equal(ist.hedefler['tls-bozuk/m2'].hataDagilimi.tls_hatasi, 1);
    } finally {
      await y.kapat();
      await tlsBozuk.kapat();
      await saglam.kapat();
    }
  });

  it('HTTP 200 boş içerik (hem stream hem stream olmayan): başarısız sayılır ve sıradaki hedefe geçer', async () => {
    const sBos = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => bos200Gonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        icerik: '   ',
      }),
    });
    const sSaglam = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Boş 200 atlatıldı',
      }),
    });

    for (const akis of [false, true]) {
      const y = await testYonlendiriciBaslat({
        lead: {
          hedefler: [
            { saglayici: 'boscu', baseURL: sBos.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            { saglayici: 'saglam', baseURL: sSaglam.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          ],
        },
      });
      try {
        const r = await sohbetIstegi(y.url, {
          model: 'lead',
          stream: akis,
          messages: [{ role: 'user', content: 'Boş 200 testi' }],
        });
        assert.equal(r.status, 200);
        if (!akis) {
          assert.equal(r.json().choices[0].message.content, 'Boş 200 atlatıldı');
        } else {
          const metin = sseOlaylariniCoz(r.metin)
            .filter((o) => !o.done)
            .map((o) => o.veri.choices?.[0]?.delta?.content || '')
            .join('');
          assert.equal(metin, 'Boş 200 atlatıldı');
        }
        const ist = await (await fetch(`${y.url}/istatistik`)).json();
        assert.equal(ist.hedefler['boscu/m1'].hataDagilimi.bos_yanit, 1);
      } finally {
        await y.kapat();
      }
    }

    await sBos.kapat();
    await sSaglam.kapat();
  });

  it('TTFT zaman aşımı: ilk anlamlı parça gecikince keser ve sıradaki hedefe geçer', async () => {
    const sYavas = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Çok geç geldim',
        gecikmeMs: 1200,
      }),
    });
    const sHizli = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Hızlı yedek kazandı',
      }),
    });

    const y = await testYonlendiriciBaslat(
      {
        lead: {
          hedefler: [
            { saglayici: 'yavas', baseURL: sYavas.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            { saglayici: 'hizli', baseURL: sHizli.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          ],
        },
      },
      { ttftMs: 150 }
    );

    try {
      const r = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'TTFT testi' }],
      });
      assert.equal(r.status, 200);
      const metin = sseOlaylariniCoz(r.metin)
        .filter((o) => !o.done)
        .map((o) => o.veri.choices?.[0]?.delta?.content || '')
        .join('');
      assert.equal(metin, 'Hızlı yedek kazandı');

      const ist = await (await fetch(`${y.url}/istatistik`)).json();
      assert.equal(ist.hedefler['yavas/m1'].hataDagilimi.ttft_zaman_asimi, 1);
    } finally {
      await y.kapat();
      await sYavas.kapat();
      await sHizli.kapat();
    }
  });

  it('Akışta ilk delta ÖNCESİ kopma sessizce geçiş yapar; SONRASI kopma düzgün hata döner ve hedefi soğutur', async () => {
    // 1) İlk delta öncesi kopma -> sessizce 2. hedefe geçiş
    const sErkenKopan = await sahteSaglayiciBaslat({
      isleyici: ({ req, res, govde }) => akisKopmaGonder(req, res, {
        model: govde.model,
        stream: true,
        ilkDeltaOncesi: true,
      }),
    });
    const sYedek = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: true,
        metin: 'Sessizce kurtarıldı',
      }),
    });

    const y1 = await testYonlendiriciBaslat({
      lead: {
        hedefler: [
          { saglayici: 'erken', baseURL: sErkenKopan.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
          { saglayici: 'yedek', baseURL: sYedek.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
        ],
      },
    });

    try {
      const r = await sohbetIstegi(y1.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'Erken kopma' }],
      });
      assert.equal(r.status, 200);
      const olaylar = sseOlaylariniCoz(r.metin);
      assert.equal(olaylar.at(-1).done, true);
      const metin = olaylar.filter((o) => !o.done).map((o) => o.veri.choices?.[0]?.delta?.content || '').join('');
      assert.equal(metin, 'Sessizce kurtarıldı');
    } finally {
      await y1.kapat();
      await sErkenKopan.kapat();
    }

    // 2) İlk delta SONRASI kopma -> yarım yanıt uydurulmaz, SSE error olayı döner, hedef soğur, sonraki istek yedeğe gider
    const sOrtaKopan = await sahteSaglayiciBaslat({
      isleyici: ({ req, res, govde }) => akisKopmaGonder(req, res, {
        model: govde.model,
        stream: true,
        ilkDeltaOncesi: false,
      }),
    });
    const y2 = await testYonlendiriciBaslat(
      {
        lead: {
          hedefler: [
            { saglayici: 'orta', baseURL: sOrtaKopan.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            { saglayici: 'yedek', baseURL: sYedek.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          ],
        },
      },
      { baslangicMs: 5000 }
    );

    try {
      const ilk = await sohbetIstegi(y2.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'Orta kopma' }],
      });
      assert.equal(ilk.status, 200);
      const olaylar = sseOlaylariniCoz(ilk.metin);
      // [DONE] uydurulmamalı; son olay yapılandırılmış hata olmalı
      assert.equal(olaylar.some((o) => o.done), false);
      const sonOlay = olaylar.at(-1);
      assert.equal(sonOlay.veri.error.code, 'stream_interrupted');

      // Hedef artık soğumada olmalı; istemci tekrar denediğinde doğrudan 2. hedefe geçmeli
      const saglik = await (await fetch(`${y2.url}/saglik`)).json();
      assert.equal(saglik.modeller.lead.hedefler[0].durum, 'sogumada');

      const ikinci = await sohbetIstegi(y2.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'Tekrar dene' }],
      });
      assert.equal(ikinci.status, 200);
      const metin = sseOlaylariniCoz(ikinci.metin)
        .filter((o) => !o.done)
        .map((o) => o.veri.choices?.[0]?.delta?.content || '')
        .join('');
      assert.equal(metin, 'Sessizce kurtarıldı');
      // İlk kopan hedef soğumada olduğu için 2. istekte hiç çağrılmadı
      assert.equal(sOrtaKopan.istekSayisiAl(), 1);
    } finally {
      await y2.kapat();
      await sOrtaKopan.kapat();
      await sYedek.kapat();
    }
  });

  it('400/401/403/404 yapılandırma hataları: uzun soğumaya alınır, açıkça uyarılır ve sıradakine geçer', async () => {
    for (const kod of [400, 401, 403, 404]) {
      const sHatali = await sahteSaglayiciBaslat({
        isleyici: ({ res }) => {
          res.writeHead(kod, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `Config error ${kod}` } }));
        },
      });
      const sSaglam = await sahteSaglayiciBaslat({
        isleyici: ({ res, govde }) => metinYanitiGonder(res, {
          model: govde.model,
          stream: false,
          metin: `Yapılandırma-${kod}-atlatıldı`,
        }),
      });
      const y = await testYonlendiriciBaslat(
        {
          lead: {
            hedefler: [
              { saglayici: 'yanlis', baseURL: sHatali.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
              { saglayici: 'saglam', baseURL: sSaglam.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
            ],
          },
        },
        { yapilandirmaHatasiMs: 12000 }
      );

      try {
        const r = await sohbetIstegi(y.url, {
          model: 'lead',
          stream: false,
          messages: [{ role: 'user', content: 'Config test' }],
        });
        assert.equal(r.status, 200);
        assert.equal(r.json().choices[0].message.content, `Yapılandırma-${kod}-atlatıldı`);
        assert.ok(y.uyariSatirlari.some((u) => u.includes(`HTTP ${kod}`) && u.includes('yapılandırma hatası')));

        const saglik = await (await fetch(`${y.url}/saglik`)).json();
        assert.equal(saglik.modeller.lead.hedefler[0].durum, 'sogumada');
        assert.ok(saglik.modeller.lead.hedefler[0].kalanSogumaSn >= 10);
      } finally {
        await y.kapat();
        await sHatali.kapat();
        await sSaglam.kapat();
      }
    }
  });

  it('Bağlam taşması: maxBaglam küçük hedefi istek atmadan ve soğutmadan atlar', async () => {
    const sKucuk = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: false,
        metin: 'Küçük hedef yanıtı',
      }),
    });
    const sBuyuk = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: false,
        metin: 'Büyük hedef yanıtı',
      }),
    });

    const y = await testYonlendiriciBaslat({
      lead: {
        hedefler: [
          { saglayici: 'kucuk', baseURL: sKucuk.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm-8k', maxBaglam: 500 },
          { saglayici: 'buyuk', baseURL: sBuyuk.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm-1m', maxBaglam: 1000000 },
        ],
      },
    });

    try {
      // Büyük istek (> 500 token) -> küçük hedefi atlamalı
      const buyukIstek = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: false,
        messages: [{ role: 'user', content: 'x'.repeat(4000) }],
      });
      assert.equal(buyukIstek.status, 200);
      assert.equal(buyukIstek.json().choices[0].message.content, 'Büyük hedef yanıtı');
      assert.equal(sKucuk.istekSayisiAl(), 0);

      // Küçük hedef soğumaya alınmamış olmalı; küçük bir istek ona gidebilmeli
      const kucukIstek = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: false,
        messages: [{ role: 'user', content: 'Kısa soru' }],
      });
      assert.equal(kucukIstek.status, 200);
      assert.equal(kucukIstek.json().choices[0].message.content, 'Küçük hedef yanıtı');
      assert.equal(sKucuk.istekSayisiAl(), 1);
    } finally {
      await y.kapat();
      await sKucuk.kapat();
      await sBuyuk.kapat();
    }
  });

  it('Araç çağrısı (tool_calls) ve bağlam korunumu: ikinci hedef birinciyle birebir aynı mesaj/araç dizisini alır', async () => {
    const s1 = await sahteSaglayiciBaslat({
      isleyici: ({ res }) => {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'busy' } }));
      },
    });
    const s2 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => aracCagrisiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        callId: 'call_korunmus_42',
        toolName: 'write',
        argsObj: { filePath: 'adim2.txt', content: 'adim2.txt\n' },
      }),
    });

    const y = await testYonlendiriciBaslat({
      'isci-kod': {
        hedefler: [
          { saglayici: 'p1', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'gercek-1' },
          { saglayici: 'p2', baseURL: s2.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'gercek-2' },
        ],
      },
    });

    const mesajGecmisi = [
      { role: 'system', content: 'Sen yardımcı bir kodlama ajanısın.' },
      { role: 'user', content: 'adim1.txt ve adim2.txt oluştur' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_adim1',
            type: 'function',
            function: { name: 'write', arguments: '{"filePath":"adim1.txt","content":"adim1.txt\\n"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_adim1', content: 'Created file successfully: adim1.txt' },
    ];
    const araclar = [
      {
        type: 'function',
        function: {
          name: 'write',
          description: 'Dosya yazar',
          parameters: {
            type: 'object',
            properties: {
              filePath: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['filePath', 'content'],
          },
        },
      },
    ];

    try {
      // 1) Stream tool_calls + bağlam korunumu
      const streamRes = await sohbetIstegi(y.url, {
        model: 'isci-kod',
        stream: true,
        temperature: 0.2,
        messages: mesajGecmisi,
        tools: araclar,
      });
      assert.equal(streamRes.status, 200);
      // Bağlam korunumu: s1 ve s2'ye giden messages ve tools birebir aynı
      assert.deepEqual(s2.alinanIstekler[0].govde.messages, s1.alinanIstekler[0].govde.messages);
      assert.deepEqual(s2.alinanIstekler[0].govde.messages, mesajGecmisi);
      assert.deepEqual(s2.alinanIstekler[0].govde.tools, araclar);
      assert.equal(s2.alinanIstekler[0].govde.temperature, 0.2);
      // Model adı hedef modele çevrilmiş olmalı
      assert.equal(s1.alinanIstekler[0].govde.model, 'gercek-1');
      assert.equal(s2.alinanIstekler[0].govde.model, 'gercek-2');

      // Stream SSE tool_calls parçalarını birleştirip doğrula
      const olaylar = sseOlaylariniCoz(streamRes.metin);
      assert.equal(olaylar.at(-1).done, true);
      const veriOlaylari = olaylar.filter((o) => !o.done).map((o) => o.veri);
      assert.ok(veriOlaylari.every((v) => v.model === 'isci-kod'));

      let birlesikArgs = '';
      let bulunanId = null;
      let bulunanAd = null;
      let bitisNedeni = null;
      for (const v of veriOlaylari) {
        const c = v.choices?.[0];
        if (c?.finish_reason) bitisNedeni = c.finish_reason;
        const tc = c?.delta?.tool_calls?.[0];
        if (tc?.id) bulunanId = tc.id;
        if (tc?.function?.name) bulunanAd = tc.function.name;
        if (tc?.function?.arguments) birlesikArgs += tc.function.arguments;
      }
      assert.equal(bulunanId, 'call_korunmus_42');
      assert.equal(bulunanAd, 'write');
      assert.equal(bitisNedeni, 'tool_calls');
      assert.deepEqual(JSON.parse(birlesikArgs), { filePath: 'adim2.txt', content: 'adim2.txt\n' });

      // 2) Stream olmayan tool_calls
      const nonStreamRes = await sohbetIstegi(y.url, {
        model: 'isci-kod',
        stream: false,
        messages: mesajGecmisi,
        tools: araclar,
      });
      assert.equal(nonStreamRes.status, 200);
      const body = nonStreamRes.json();
      assert.equal(body.model, 'isci-kod');
      assert.equal(body.choices[0].finish_reason, 'tool_calls');
      assert.equal(body.choices[0].message.tool_calls[0].id, 'call_korunmus_42');
      assert.equal(body.choices[0].message.tool_calls[0].function.name, 'write');
      assert.deepEqual(JSON.parse(body.choices[0].message.tool_calls[0].function.arguments), {
        filePath: 'adim2.txt',
        content: 'adim2.txt\n',
      });
    } finally {
      await y.kapat();
      await s1.kapat();
      await s2.kapat();
    }
  });

  it('Soğuma süresi dolunca hedef tekrar denenir ve iyileşince soğumadan çıkar', async () => {
    let simdi = 1_000_000;
    let s1Bozuk = true;

    const s1 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => {
        if (s1Bozuk) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'down' } }));
          return;
        }
        metinYanitiGonder(res, { model: govde.model, stream: false, metin: 's1 iyileşti' });
      },
    });
    const s2 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: false,
        metin: 's2 yedek',
      }),
    });

    const y = await testYonlendiriciBaslat(
      {
        lead: {
          hedefler: [
            { saglayici: 'p1', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            { saglayici: 'p2', baseURL: s2.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          ],
        },
      },
      { baslangicMs: 10_000, saat: () => simdi }
    );

    try {
      // 1. istek: s1 503 verir -> 10 sn soğumaya girer, s2 yanıtlar
      const r1 = await sohbetIstegi(y.url, { model: 'lead', stream: false, messages: [{ role: 'user', content: '1' }] });
      assert.equal(r1.json().choices[0].message.content, 's2 yedek');
      assert.equal(s1.istekSayisiAl(), 1);

      // 2. istek (5 sn sonra): s1 hala soğumada -> atlanır, doğrudan s2
      simdi += 5_000;
      const r2 = await sohbetIstegi(y.url, { model: 'lead', stream: false, messages: [{ role: 'user', content: '2' }] });
      assert.equal(r2.json().choices[0].message.content, 's2 yedek');
      assert.equal(s1.istekSayisiAl(), 1);

      // 3. istek (10 sn geçtikten sonra): s1 iyileşti -> tekrar denenir ve kazanır
      simdi += 6_000;
      s1Bozuk = false;
      const r3 = await sohbetIstegi(y.url, { model: 'lead', stream: false, messages: [{ role: 'user', content: '3' }] });
      assert.equal(r3.json().choices[0].message.content, 's1 iyileşti');
      assert.equal(s1.istekSayisiAl(), 2);
    } finally {
      await y.kapat();
      await s1.kapat();
      await s2.kapat();
    }
  });

  it('Zincir tükenirse istemciye HTTP 429 ve Retry-After: 120 döner', async () => {
    const s1 = await sahteSaglayiciBaslat({
      isleyici: ({ res }) => {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '10' });
        res.end(JSON.stringify({ error: { message: 'limit 1' } }));
      },
    });
    const s2 = await sahteSaglayiciBaslat({
      isleyici: ({ res }) => {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'down 2' } }));
      },
    });

    const y = await testYonlendiriciBaslat({
      lead: {
        hedefler: [
          { saglayici: 'p1', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
          { saglayici: 'p2', baseURL: s2.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
        ],
      },
    });

    try {
      const r = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'Tükenme testi' }],
      });
      assert.equal(r.status, 429);
      assert.equal(r.headers.get('retry-after'), '120');
      const body = r.json();
      assert.equal(body.error.code, 'all_targets_exhausted');
      assert.equal(body.error.retry_after, 120);
    } finally {
      await y.kapat();
      await s1.kapat();
      await s2.kapat();
    }
  });

  it('Eşzamanlı istekler birbirine karışmadan doğru yanıtları alır', async () => {
    const s1 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => {
        const icerik = govde.messages[0].content;
        // Çift numaralı istekleri 503 ile ikinci hedefe düşür
        if (icerik.includes('failover')) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'busy' } }));
          return;
        }
        metinYanitiGonder(res, {
          model: govde.model,
          stream: Boolean(govde.stream),
          metin: `S1:${icerik}`,
          gecikmeMs: 25,
        });
      },
    });
    const s2 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => {
        const icerik = govde.messages[0].content;
        metinYanitiGonder(res, {
          model: govde.model,
          stream: Boolean(govde.stream),
          metin: `S2:${icerik}`,
          gecikmeMs: 20,
        });
      },
    });

    const y = await testYonlendiriciBaslat(
      {
        lead: {
          hedefler: [
            { saglayici: 'p1', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            { saglayici: 'p2', baseURL: s2.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'm2' },
          ],
        },
      },
      { baslangicMs: 1 }
    );

    try {
      const gorevler = Array.from({ length: 10 }, (_, i) => {
        const akis = i % 2 === 0;
        const metin = i % 3 === 0 ? `failover-${i}` : `normal-${i}`;
        return sohbetIstegi(y.url, {
          model: 'lead',
          stream: akis,
          messages: [{ role: 'user', content: metin }],
        }).then((r) => ({ i, akis, metin, r }));
      });

      const sonuclar = await Promise.all(gorevler);
      for (const { akis, metin, r } of sonuclar) {
        assert.equal(r.status, 200);
        const cikti = akis
          ? sseOlaylariniCoz(r.metin).filter((o) => !o.done).map((o) => o.veri.choices?.[0]?.delta?.content || '').join('')
          : r.json().choices[0].message.content;
        assert.ok(cikti.endsWith(`:${metin}`), `Beklenen son ek :${metin}, gelen: ${cikti}`);
      }

      const ist = await (await fetch(`${y.url}/istatistik`)).json();
      assert.equal(ist.toplamIstek, 10);
      assert.equal(ist.basariliIstek, 10);
    } finally {
      await y.kapat();
      await s1.kapat();
      await s2.kapat();
    }
  });

  it('JSONL log gizliliği: deneme meta verilerini yazar ama mesaj içeriğini ve anahtarı ASLA yazmaz', async () => {
    const geciciDizin = fs.mkdtempSync(path.join(os.tmpdir(), 'uy-test-'));
    const logYolu = path.join(geciciDizin, 'istekler.jsonl');

    const s1 = await sahteSaglayiciBaslat({
      isleyici: ({ res }) => {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '5' });
        res.end('{}');
      },
    });
    const s2 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: false,
        metin: 'COK_GIZLI_YANIT_METNI_9876',
      }),
    });

    const y = await testYonlendiriciBaslat(
      {
        lead: {
          hedefler: [
            { saglayici: 'nvidia', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'kimi' },
            { saglayici: 'unorouter', baseURL: s2.baseURL, apiKeyEnv: 'ANAHTAR_2', model: 'kimi-free' },
          ],
        },
      },
      { logDosyasi: logYolu }
    );

    try {
      const r = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: false,
        messages: [{ role: 'user', content: 'COK_GIZLI_KULLANICI_MESAJI_1234' }],
      });
      assert.equal(r.status, 200);

      const hamLog = fs.readFileSync(logYolu, 'utf8');
      assert.equal(hamLog.includes('COK_GIZLI_KULLANICI_MESAJI_1234'), false);
      assert.equal(hamLog.includes('COK_GIZLI_YANIT_METNI_9876'), false);
      assert.equal(hamLog.includes('gizli-test-anahtari'), false);

      const kayit = JSON.parse(hamLog.trim());
      assert.equal(kayit.sanalModel, 'lead');
      assert.equal(kayit.sonuc, 'basarili');
      assert.equal(kayit.secilenHedef, 'unorouter/kimi-free');
      assert.equal(kayit.denemeler.length, 2);
      assert.equal(kayit.denemeler[0].httpDurum, 429);
      assert.equal(kayit.denemeler[0].hataTuru, 'hiz_siniri');
      assert.equal(kayit.denemeler[1].durum, 'basarili');
    } finally {
      await y.kapat();
      await s1.kapat();
      await s2.kapat();
      fs.rmSync(geciciDizin, { recursive: true, force: true });
    }
  });

  it('Bilinmeyen sanal model (404) ve bozuk istemci JSON (400) isteklerini hedef harcamadan reddeder', async () => {
    const s1 = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, { model: govde.model, stream: false, metin: 'ok' }),
    });
    const y = await testYonlendiriciBaslat({
      lead: {
        hedefler: [{ saglayici: 'p1', baseURL: s1.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' }],
      },
    });

    try {
      const bozuk = await fetch(`${y.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bozuk-json',
      });
      assert.equal(bozuk.status, 400);

      const bilinmeyen = await sohbetIstegi(y.url, {
        model: 'yok-boyle-model',
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.equal(bilinmeyen.status, 404);
      assert.equal(s1.istekSayisiAl(), 0);
    } finally {
      await y.kapat();
      await s1.kapat();
    }
  });

  it('Ekstra başlıklar, eksik ortam anahtarı atlama, SSE içi 200 hata ve stream dışı yarım JSON kopması doğru yönetilir', async () => {
    const sSseHata = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => {
        if (!govde.stream) {
          akisKopmaGonder(res.req, res, { model: govde.model, stream: false });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: {"error":{"message":"Provider overloaded","code":503}}\n\n');
        res.end();
      },
    });
    const sSaglam = await sahteSaglayiciBaslat({
      isleyici: ({ res, govde }) => metinYanitiGonder(res, {
        model: govde.model,
        stream: Boolean(govde.stream),
        metin: 'Ekstra başlık + kurtarma tamam',
        reasoning: 'Adım adım düşünüyorum',
      }),
    });

    const y = await testYonlendiriciBaslat(
      {
        lead: {
          hedefler: [
            { saglayici: 'anahtarsiz', baseURL: sSaglam.baseURL, apiKeyEnv: 'EKSIK_ENV_VAR', model: 'm0' },
            { saglayici: 'ssehata', baseURL: sSseHata.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'm1' },
            {
              saglayici: 'openrouter',
              baseURL: sSaglam.baseURL,
              apiKeyEnv: 'ANAHTAR_2',
              model: 'm2',
              ekstraBasliklar: { 'X-Title': 'ucretsiz-yonlendirici-test' },
            },
          ],
        },
      },
      { baslangicMs: 1 }
    );

    try {
      // 1) Stream: hedef 0 eksik anahtar -> atla, hedef 1 HTTP 200 SSE inline error -> geçiş, hedef 2 ekstra başlıkla başarılı
      const rStream = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: true,
        messages: [{ role: 'user', content: 'SSE içi hata' }],
      });
      assert.equal(rStream.status, 200);
      const olaylar = sseOlaylariniCoz(rStream.metin).filter((o) => !o.done);
      assert.ok(olaylar.some((o) => o.veri.choices?.[0]?.delta?.reasoning_content === 'Adım adım düşünüyorum'));
      const metin = olaylar.map((o) => o.veri.choices?.[0]?.delta?.content || '').join('');
      assert.equal(metin, 'Ekstra başlık + kurtarma tamam');
      assert.equal(sSaglam.alinanIstekler[0].basliklar['x-title'], 'ucretsiz-yonlendirici-test');

      // 2) Non-stream: hedef 1 yarım JSON ile soket koparır -> hedef 2 kurtarır
      await new Promise((r) => setTimeout(r, 10));
      const rNonStream = await sohbetIstegi(y.url, {
        model: 'lead',
        stream: false,
        messages: [{ role: 'user', content: 'Yarım JSON' }],
      });
      assert.equal(rNonStream.status, 200);
      assert.equal(rNonStream.json().choices[0].message.content, 'Ekstra başlık + kurtarma tamam');
    } finally {
      await y.kapat();
      await sSseHata.kapat();
      await sSaglam.kapat();
    }
  });

  it('CLI girişi: node src/sunucu.mjs --config yonlendirici.ornek.json açılır ve /v1/models + /saglik yanıtlar', async () => {
    const kokDizin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const sunucuYolu = path.join(kokDizin, 'src', 'sunucu.mjs');
    const ornekYolu = path.join(kokDizin, 'yonlendirici.ornek.json');

    const cocuk = spawn(process.execPath, [sunucuYolu, '--config', ornekYolu, '--port', '0'], {
      cwd: kokDizin,
      env: { PATH: process.env.PATH || '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    try {
      const dinlemeUrl = await new Promise((resolve, reject) => {
        let cikti = '';
        const zamanlayici = setTimeout(() => reject(new Error(`CLI başlatma zaman aşımı: ${cikti}`)), 5000);
        cocuk.stdout.on('data', (parca) => {
          cikti += parca.toString('utf8');
          const eslesme = /http:\/\/127\.0\.0\.1:\d+/.exec(cikti);
          if (eslesme) {
            clearTimeout(zamanlayici);
            resolve(eslesme[0]);
          }
        });
        cocuk.once('exit', (kod) => {
          clearTimeout(zamanlayici);
          reject(new Error(`CLI erken kapandı (kod=${kod}): ${cikti}`));
        });
      });

      const models = await (await fetch(`${dinlemeUrl}/v1/models`)).json();
      assert.deepEqual(models.data.map((m) => m.id), ['lead', 'isci-kod', 'isci-hizli']);

      const saglik = await (await fetch(`${dinlemeUrl}/saglik`)).json();
      assert.equal(saglik.durum, 'ok');
      assert.equal(saglik.modeller.lead.hedefler[0].durum, 'eksik_anahtar');
    } finally {
      cocuk.kill();
      await new Promise((resolve) => cocuk.once('exit', resolve));
    }
  });
});

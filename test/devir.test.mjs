// OpenCode devri: zincirde sıra OpenCode'un kendi çalıştıracağı modele gelince yönlendirici isteği devreder,
// eklenti oturumu o modele geçirir; model düşünce zincire geri döner.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { EKLENTI_KLASORU, opencodeDosyasinaBagla } from '../src/kontrol.mjs';
import { sunucuOlustur } from '../src/sunucu.mjs';
import eklenti from '../src/opencode-eklenti/index.js';
import { metinYanitiGonder, sahteSaglayiciBaslat } from './yardimci/sahte-saglayici.mjs';

const OPENCODE_UA = 'opencode/2.4.4 ai-sdk/provider-utils/4.0.23 runtime/bun/1.4.4';
const KONTROL = { 'x-yonlendirici': 'arayuz', 'Content-Type': 'application/json' };

async function baslat(modeller) {
  const ornek = sunucuOlustur(
    {
      sunucu: { host: '127.0.0.1', port: 0 },
      zamanAsimi: { ttftMs: 250, akisBostaMs: 500, toplamIstekMs: 1500 },
      soguma: { baslangicMs: 200, maksimumMs: 2000, yapilandirmaHatasiMs: 5000 },
      tukenmeRetryAfterSn: 120,
      logDosyasi: null,
      konsolLog: true,
      modeller,
    },
    { env: { ANAHTAR_1: 'gizli-1' }, konsolYazici: () => {}, uyariYazici: () => {} }
  );
  const bilgi = await ornek.baslat();
  return { ...ornek, ...bilgi };
}

const sohbet = (url, model, basliklar = {}) => fetch(`${url}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...basliklar },
  body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: 'Selam' }] }),
});

describe('OpenCode devri', () => {
  it('eklenti görülmediyse OpenCode hedefini atlar, sonraki hedefe geçer', async () => {
    const s = await sahteSaglayiciBaslat({
      ad: 'yedek',
      isleyici: ({ res, govde }) => metinYanitiGonder(res, { model: govde.model, stream: false, metin: 'yedek' }),
    });
    const y = await baslat({
      lead: { hedefler: [
        { saglayici: 'opencode', baseURL: s.baseURL, model: 'big-pickle' },
        { saglayici: 'nvidia', baseURL: s.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'kimi' },
      ] },
    });
    try {
      const r = await sohbet(y.url, 'lead', { 'User-Agent': OPENCODE_UA });
      assert.equal(r.status, 200);
      assert.equal((await r.json()).choices[0].message.content, 'yedek');
      // OpenCode hedefine yönlendirici hiç istek atmadı
      assert.ok(s.alinanIstekler.every((i) => i.govde.model !== 'big-pickle'));
    } finally {
      await y.kapat();
      await s.kapat();
    }
  });

  it('eklenti görüldüyse ve istek OpenCode\'dan geliyorsa sırası gelen OpenCode modelini devreder', async () => {
    const s = await sahteSaglayiciBaslat({
      ad: 'yedek',
      isleyici: ({ res, govde }) => metinYanitiGonder(res, { model: govde.model, stream: false, metin: 'yedek' }),
    });
    const y = await baslat({
      lead: { hedefler: [
        { saglayici: 'opencode', baseURL: s.baseURL, model: 'big-pickle' },
        { saglayici: 'nvidia', baseURL: s.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'kimi', dogrudan: false },
      ] },
    });
    try {
      const merhaba = await fetch(`${y.url}/api/eklenti/merhaba`, { method: 'POST', headers: KONTROL, body: '{}' });
      assert.equal(merhaba.status, 200);

      // OpenCode dışından gelen istek devredilmez (eklentisiz istemci 120 sn boşuna beklemesin)
      const disari = await sohbet(y.url, 'lead', { 'User-Agent': 'curl/8' });
      assert.equal(disari.status, 200);

      const r = await sohbet(y.url, 'lead', { 'User-Agent': OPENCODE_UA, 'x-opencode-session-id': 'ses_1' });
      assert.equal(r.status, 429);
      assert.equal(r.headers.get('retry-after'), '120');
      const hata = (await r.json()).error;
      assert.equal(hata.code, 'opencode_devret');
      assert.equal(hata.yonlendir, 'opencode/big-pickle');
      assert.equal(hata.rol, 'lead');
      assert.ok(s.alinanIstekler.every((i) => i.govde.model !== 'big-pickle'));

      // Eklenti: OpenCode'da big-pickle düştü → soğumaya alınır, oturum zincire döner
      const devret = await fetch(`${y.url}/api/eklenti/devret`, {
        method: 'POST',
        headers: KONTROL,
        body: JSON.stringify({ oturum: 'ses_1', model: 'opencode/big-pickle', hataTuru: 'provider.free-limit' }),
      });
      assert.deepEqual(await devret.json(), { tamam: true, model: 'yerel-yonlendirici/lead', rol: 'lead' });

      // Zincire dönünce soğumadaki OpenCode modeli atlanır, sıradaki hedef çalışır
      const sonra = await sohbet(y.url, 'lead', { 'User-Agent': OPENCODE_UA, 'x-opencode-session-id': 'ses_1' });
      assert.equal(sonra.status, 200);
      assert.equal((await sonra.json()).choices[0].message.content, 'yedek');

      // Kontrol uçları arayüz başlığı olmadan kabul edilmez
      const izinsiz = await fetch(`${y.url}/api/eklenti/devret`, { method: 'POST', body: '{}' });
      assert.equal(izinsiz.status, 403);
    } finally {
      await y.kapat();
      await s.kapat();
    }
  });

  it('OpenCode ücretsiz kotası dolunca (free-limit) tüm roller boyunca bütün OpenCode hedefleri atlanır', async () => {
    const s = await sahteSaglayiciBaslat({
      ad: 'yedek',
      isleyici: ({ res, govde }) => metinYanitiGonder(res, { model: govde.model, stream: false, metin: 'yedek' }),
    });
    const y = await baslat({
      'isci-kod': { hedefler: [
        { saglayici: 'opencode', baseURL: s.baseURL, model: 'deepseek-free' },
        { saglayici: 'opencode', baseURL: s.baseURL, model: 'hy4-free' },
        { saglayici: 'nvidia', baseURL: s.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'minimax' },
      ] },
      'isci-hizli': { hedefler: [
        { saglayici: 'opencode', baseURL: s.baseURL, model: 'hy4-free' },
        { saglayici: 'nvidia', baseURL: s.baseURL, apiKeyEnv: 'ANAHTAR_1', model: 'minimax' },
      ] },
    });
    try {
      await fetch(`${y.url}/api/eklenti/merhaba`, { method: 'POST', headers: KONTROL, body: '{}' });
      const ilk = await sohbet(y.url, 'isci-kod', { 'User-Agent': OPENCODE_UA, 'x-opencode-session-id': 'ses_k' });
      assert.equal((await ilk.json()).error.yonlendir, 'opencode/deepseek-free');
      await fetch(`${y.url}/api/eklenti/devret`, {
        method: 'POST',
        headers: KONTROL,
        body: JSON.stringify({ oturum: 'ses_k', model: 'opencode/deepseek-free', hataTuru: 'provider.free-limit' }),
      });
      // Aynı rolde ikinci OpenCode modeline devredilmez, doğrudan nvidia'ya geçilir
      const kod = await sohbet(y.url, 'isci-kod', { 'User-Agent': OPENCODE_UA, 'x-opencode-session-id': 'ses_k' });
      assert.equal(kod.status, 200);
      // Başka roldeki OpenCode hedefi de soğumada
      const hizli = await sohbet(y.url, 'isci-hizli', { 'User-Agent': OPENCODE_UA, 'x-opencode-session-id': 'ses_h' });
      assert.equal(hizli.status, 200);
      assert.equal((await hizli.json()).choices[0].message.content, 'yedek');
    } finally {
      await y.kapat();
      await s.kapat();
    }
  });

  it('"dogrudan" işaretli herhangi bir hedef de devredilir', async () => {
    const y = await baslat({
      'isci-kod': { hedefler: [{ saglayici: 'nvidia', baseURL: 'http://127.0.0.1:9', model: 'mistral-large', dogrudan: true }] },
    });
    try {
      await fetch(`${y.url}/api/eklenti/merhaba`, { method: 'POST', headers: KONTROL, body: '{}' });
      const r = await sohbet(y.url, 'isci-kod', { 'User-Agent': OPENCODE_UA });
      assert.equal(r.status, 429);
      assert.equal((await r.json()).error.yonlendir, 'nvidia/mistral-large');
    } finally {
      await y.kapat();
    }
  });

  it('Bağla, OpenCode ayarına sağlayıcıyla birlikte eklentiyi de bir kez yazar', () => {
    const klasor = fs.mkdtempSync(path.join(os.tmpdir(), 'yy-bagla-'));
    const dosya = path.join(klasor, 'opencode.json');
    const blok = { name: 'Y', package: 'aisdk:@ai-sdk/openai-compatible', settings: { baseURL: 'http://x/v1', apiKey: 'y' }, models: {} };
    opencodeDosyasinaBagla(dosya, blok, EKLENTI_KLASORU);
    opencodeDosyasinaBagla(dosya, blok, EKLENTI_KLASORU);
    const j = JSON.parse(fs.readFileSync(dosya, 'utf8'));
    assert.deepEqual(j.plugins, [EKLENTI_KLASORU]);
    assert.ok(j.providers['yerel-yonlendirici']);
    fs.rmSync(klasor, { recursive: true, force: true });
  });
});

describe('OpenCode devir eklentisi (sahte OpenCode bağlamı)', () => {
  async function eklentiKur(yanitlar) {
    const cagrilar = [];
    const eskiFetch = globalThis.fetch;
    globalThis.fetch = async (url, secenek) => {
      const yol = new URL(url).pathname;
      cagrilar.push({ yol, govde: JSON.parse(secenek.body || '{}'), basliklar: secenek.headers });
      const veri = yanitlar[yol] ?? { tamam: true };
      return { ok: true, json: async () => veri };
    };
    let kanca = null;
    const gecisler = [];
    const ctx = {
      session: {
        hook: async (ad, fn) => { if (ad === 'retry') kanca = fn; },
        switchModel: async (a) => { gecisler.push(a); },
      },
    };
    try {
      await eklenti.setup(ctx);
    } finally {
      globalThis.fetch = eskiFetch;
    }
    const calistir = async (event) => {
      globalThis.fetch = async (url, secenek) => {
        const yol = new URL(url).pathname;
        cagrilar.push({ yol, govde: JSON.parse(secenek.body || '{}'), basliklar: secenek.headers });
        return { ok: true, json: async () => yanitlar[yol] ?? { tamam: false } };
      };
      try {
        await kanca(event);
      } finally {
        globalThis.fetch = eskiFetch;
      }
      return event;
    };
    return { cagrilar, gecisler, calistir };
  }

  it('açılışta yönlendiriciye kendini bildirir', async () => {
    const e = await eklentiKur({});
    assert.equal(e.cagrilar[0].yol, '/api/eklenti/merhaba');
    assert.equal(e.cagrilar[0].basliklar['x-yonlendirici'], 'arayuz');
  });

  it('yönlendiricinin devir cevabında oturumu söylenen modele geçirir ve hemen yeniden dener', async () => {
    const e = await eklentiKur({});
    const event = await e.calistir({
      sessionID: 'ses_1',
      model: { providerID: 'yerel-yonlendirici', id: 'lead' },
      error: { type: 'provider.rate-limit', response: { body: JSON.stringify({ error: { code: 'opencode_devret', yonlendir: 'opencode/big-pickle', rol: 'lead' } }) } },
      decision: { retry: true, delay: 120_000 },
    });
    assert.deepEqual(e.gecisler, [{ sessionID: 'ses_1', model: { providerID: 'opencode', id: 'big-pickle' } }]);
    assert.deepEqual(event.decision, { retry: true, delay: 0 });
  });

  it('yönlendiricinin sıradan tükenme 429\'una dokunmaz', async () => {
    const e = await eklentiKur({});
    const event = await e.calistir({
      sessionID: 'ses_1',
      model: { providerID: 'yerel-yonlendirici', id: 'lead' },
      error: { type: 'provider.rate-limit', response: { body: JSON.stringify({ error: { code: 'all_targets_exhausted' } }) } },
      decision: { retry: true, delay: 120_000 },
    });
    assert.equal(e.gecisler.length, 0);
    assert.deepEqual(event.decision, { retry: true, delay: 120_000 });
  });

  it('OpenCode modeli düşünce yönlendiriciye bildirir ve zincire geri döner', async () => {
    const e = await eklentiKur({ '/api/eklenti/devret': { tamam: true, model: 'yerel-yonlendirici/lead', rol: 'lead' } });
    const event = await e.calistir({
      sessionID: 'ses_1',
      model: { providerID: 'opencode', id: 'big-pickle' },
      error: { type: 'provider.free-limit', retryAfterMs: 60_000 },
      decision: { retry: false },
    });
    const bildirim = e.cagrilar.find((c) => c.yol === '/api/eklenti/devret');
    assert.deepEqual(bildirim.govde, { oturum: 'ses_1', model: 'opencode/big-pickle', hataTuru: 'provider.free-limit', retryAfterMs: 60_000 });
    assert.deepEqual(e.gecisler, [{ sessionID: 'ses_1', model: { providerID: 'yerel-yonlendirici', id: 'lead' } }]);
    assert.deepEqual(event.decision, { retry: true, delay: 0 });
  });

  it('yönlendirici modeli tanımıyorsa OpenCode\'un kararına dokunmaz', async () => {
    const e = await eklentiKur({ '/api/eklenti/devret': { tamam: false } });
    const event = await e.calistir({
      sessionID: 'ses_2',
      model: { providerID: 'anthropic', id: 'x' },
      error: { type: 'provider.rate-limit' },
      decision: { retry: true, delay: 5000 },
    });
    assert.equal(e.gecisler.length, 0);
    assert.deepEqual(event.decision, { retry: true, delay: 5000 });
  });
});

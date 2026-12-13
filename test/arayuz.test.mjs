import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jsoncAyristir, adiUcretsizMi, saglayicilariOku, opencodeAnahtarOku } from '../src/opencode.mjs';
import { apiAnahtariCoz, yapilandirmaDogrula } from '../src/yapilandirma.mjs';
import { sunucuOlustur } from '../src/sunucu.mjs';
import { opencodeDosyasinaBagla, saglayiciBlogu, varsayilanYapilandirma } from '../src/kontrol.mjs';

function geciciOpencode() {
  const kok = fs.mkdtempSync(path.join(os.tmpdir(), 'yonlendirici-oc-'));
  const auth = path.join(kok, 'auth.json');
  const cfgDizin = path.join(kok, 'config');
  const katalog = path.join(kok, 'models.json');
  fs.mkdirSync(cfgDizin);
  fs.writeFileSync(auth, JSON.stringify({ deneme: { type: 'api', key: 'gizli-anahtar-123' } }));
  fs.writeFileSync(path.join(cfgDizin, 'opencode.jsonc'), `{
    // yorum satırı
    "providers": {
      "ozel": { "settings": { "baseURL": "http://ornek.local/v1" }, "models": { "a:free": { "cost": { "input": 0, "output": 0 } }, "b": { "cost": { "input": 0, "output": 0 } } } },
    },
  }`);
  fs.writeFileSync(katalog, JSON.stringify({
    deneme: { name: 'Deneme', api: 'http://deneme.local/v1', models: {
      bedava: { name: 'Bedava', cost: { input: 0, output: 0 }, tool_call: true, limit: { context: 1000 } },
      ucretli: { name: 'Ücretli', cost: { input: 1, output: 2 }, tool_call: true },
    } },
  }));
  return {
    kok,
    env: { ...process.env, YONLENDIRICI_OPENCODE_AUTH: auth, YONLENDIRICI_OPENCODE_CONFIG_DIR: cfgDizin, YONLENDIRICI_OPENCODE_KATALOG: katalog },
  };
}

test('JSONC: yorum ve sondaki virgül temizlenir, dizelerdeki // korunur', () => {
  const v = jsoncAyristir('{ "u": "https://x.com/a", // yorum\n "b": [1,2,], /* blok */ }');
  assert.deepEqual(v, { u: 'https://x.com/a', b: [1, 2] });
});

test('Ad tabanlı ücretsiz tespiti', () => {
  assert.equal(adiUcretsizMi('kimi-k3:free'), true);
  assert.equal(adiUcretsizMi('deepseek-v4-flash-free'), true);
  assert.equal(adiUcretsizMi('freedom-model'), false);
});

test('Sağlayıcılar OpenCode dosyalarından okunur; anahtar dönmez; özel dosyadaki 0 fiyatına güvenilmez', () => {
  const { env } = geciciOpencode();
  const liste = saglayicilariOku(env);
  const deneme = liste.find((s) => s.id === 'deneme');
  assert.equal(deneme.baseURL, 'http://deneme.local/v1');
  assert.equal(deneme.anahtarVar, true);
  assert.equal(JSON.stringify(liste).includes('gizli-anahtar-123'), false);
  assert.equal(deneme.modeller.bedava.ucretsiz, true);
  assert.equal(deneme.modeller.ucretli.ucretsiz, false);
  const ozel = liste.find((s) => s.id === 'ozel');
  assert.equal(ozel.modeller['a:free'].ucretsiz, true);
  assert.equal(ozel.modeller.b.ucretsiz, false);
  assert.equal(opencodeAnahtarOku('deneme', env), 'gizli-anahtar-123');
});

test('opencodeSaglayici: adres katalogdan bulunur, anahtar OpenCode dosyasından okunur', () => {
  const { env } = geciciOpencode();
  const y = yapilandirmaDogrula({ modeller: { lead: { hedefler: [{ opencodeSaglayici: 'deneme', model: 'bedava' }] } } }, process.cwd(), {
    saglayiciAdresi: (id) => saglayicilariOku(env).find((s) => s.id === id)?.baseURL,
  });
  const h = y.modeller.lead.hedefler[0];
  assert.equal(h.baseURL, 'http://deneme.local/v1');
  assert.equal(h.saglayici, 'deneme');
  assert.equal(apiAnahtariCoz(h, env).anahtar, 'gizli-anahtar-123');
});

test('Boş zincire izin verilir (ilk kurulum)', () => {
  const y = yapilandirmaDogrula(varsayilanYapilandirma());
  assert.deepEqual(Object.keys(y.modeller), ['lead', 'isci-kod', 'isci-hizli']);
});

test('Arayüz API: başlıksız ve yabancı kaynaklı istekler reddedilir, zincir kaydı anında geçerli olur', async () => {
  const { kok, env } = geciciOpencode();
  const dosya = path.join(kok, 'yonlendirici.json');
  fs.writeFileSync(dosya, JSON.stringify(varsayilanYapilandirma()));
  const ham = varsayilanYapilandirma();
  ham.sunucu.port = 0;
  ham.konsolLog = false;
  ham.logDosyasi = null;
  const ornek = sunucuOlustur(ham, { env, yapilandirmaDosyasi: dosya });
  const { port } = await ornek.baslat();
  const taban = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${taban}/api/durum`)).status, 403);
    assert.equal((await fetch(`${taban}/api/durum`, { headers: { 'X-Yonlendirici': 'arayuz', Origin: 'https://kotu.site' } })).status, 403);
    const iyi = { 'X-Yonlendirici': 'arayuz', 'Content-Type': 'application/json' };
    assert.equal((await fetch(`${taban}/api/durum`, { headers: iyi })).status, 200);
    assert.equal((await fetch(`${taban}/`)).status, 200);

    const kaydet = await fetch(`${taban}/api/zincirler`, {
      method: 'PUT',
      headers: iyi,
      body: JSON.stringify({ modeller: { lead: { aciklama: 'x', hedefler: [{ saglayici: 'p', baseURL: 'http://p.local/v1', model: 'm' }] } } }),
    });
    assert.equal(kaydet.status, 200);
    assert.deepEqual(Object.keys(ornek.yonlendirici.yapilandirma.modeller), ['lead']);
    assert.equal(JSON.parse(fs.readFileSync(dosya, 'utf8')).modeller.lead.hedefler.length, 1);

    const bozuk = await fetch(`${taban}/api/zincirler`, { method: 'PUT', headers: iyi, body: JSON.stringify({ modeller: { lead: { hedefler: [{ model: 'm' }] } } }) });
    assert.equal(bozuk.status, 400);

    const modeller = await (await fetch(`${taban}/v1/models`)).json();
    assert.deepEqual(modeller.data.map((m) => m.id), ['lead']);
  } finally {
    await ornek.kapat();
  }
});

test('Projeye bağlama: opencode.json oluşturulur, var olan dosya yedeklenir ve korunur', () => {
  const kok = fs.mkdtempSync(path.join(os.tmpdir(), 'yonlendirici-bagla-'));
  const dosya = path.join(kok, 'opencode.json');
  fs.writeFileSync(dosya, '{ "providers": { "baska": { "name": "B" } }, "theme": "x" }');
  const y = yapilandirmaDogrula(varsayilanYapilandirma());
  opencodeDosyasinaBagla(dosya, saglayiciBlogu(y, 'http://127.0.0.1:43100'));
  const sonuc = JSON.parse(fs.readFileSync(dosya, 'utf8'));
  assert.equal(sonuc.theme, 'x');
  assert.ok(sonuc.providers.baska);
  assert.equal(sonuc.providers['yerel-yonlendirici'].settings.baseURL, 'http://127.0.0.1:43100/v1');
  assert.deepEqual(Object.keys(sonuc.providers['yerel-yonlendirici'].models), ['lead', 'isci-kod', 'isci-hizli']);
  assert.ok(fs.existsSync(`${dosya}.yonlendirici-yedek`));
});

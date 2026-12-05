import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SseAyristirici,
  anlamliDeltaVarMi,
  modelAlaniYenidenYaz,
  streamOlmayanYanitKontrol,
} from '../src/akistan.mjs';
import { tahminiTokenHesapla } from '../src/baglam.mjs';
import { konsolSatiriBicimle } from '../src/gozlem.mjs';
import { SogumaYoneticisi, retryAfterAyristir } from '../src/soguma.mjs';
import { apiAnahtariCoz, yapilandirmaDogrula } from '../src/yapilandirma.mjs';

describe('Birim Testleri', () => {
  it('yapilandirmaDogrula: ham apiKey alanını güvenlik gereği reddeder', () => {
    assert.throws(
      () => yapilandirmaDogrula({
        modeller: {
          lead: {
            hedefler: [
              {
                saglayici: 'test',
                baseURL: 'http://127.0.0.1:4000/v1',
                apiKey: 'gizli-anahtar-yasak',
                model: 'm1',
              },
            ],
          },
        },
      }),
      /apiKeyEnv/
    );
  });

  it('apiAnahtariCoz: anahtarı yalnızca ortam değişkeninden okur', () => {
    const varSonuc = apiAnahtariCoz({ apiKeyEnv: 'TEST_KEY' }, { TEST_KEY: '  abc123  ' });
    assert.deepEqual(varSonuc, { gerekli: true, mevcut: true, anahtar: 'abc123' });

    const yokSonuc = apiAnahtariCoz({ apiKeyEnv: 'OLMAYAN_KEY' }, {});
    assert.deepEqual(yokSonuc, { gerekli: true, mevcut: false, anahtar: null });

    const anahtarsiz = apiAnahtariCoz({ apiKeyEnv: null }, {});
    assert.deepEqual(anahtarsiz, { gerekli: false, mevcut: true, anahtar: null });
  });

  it('retryAfterAyristir: sayı ve HTTP tarih biçimlerini milisaniyeye çevirir', () => {
    assert.equal(retryAfterAyristir('5'), 5000);
    assert.equal(retryAfterAyristir('120'), 120000);
    const simdi = Date.parse('2026-12-06T00:00:00Z');
    assert.equal(retryAfterAyristir('Sun, 06 Dec 2026 00:01:30 GMT', simdi), 90000);
    assert.equal(retryAfterAyristir('gecersiz'), null);
  });

  it('SogumaYoneticisi: Retry-After, üstel artış ve uzun yapılandırma soğumasını uygular', () => {
    let simdi = 1000;
    const soguma = new SogumaYoneticisi(
      {
        baslangicMs: 1000,
        maksimumMs: 8000,
        yapilandirmaHatasiMs: 60000,
        maxRetryAfterMs: 120000,
      },
      () => simdi
    );

    // 1. hata: üstel taban 1000 ms
    assert.equal(soguma.hataKaydet('h1', { hataTuru: 'sunucu_hatasi', httpDurum: 503 }), 1000);
    assert.equal(soguma.sogumadaMi('h1'), true);

    simdi += 1001;
    assert.equal(soguma.sogumadaMi('h1'), false);

    // 2. ardışık hata: 2000 ms
    assert.equal(soguma.hataKaydet('h1', { hataTuru: 'sunucu_hatasi', httpDurum: 503 }), 2000);
    // 3. ardışık hata: 4000 ms
    assert.equal(soguma.hataKaydet('h1', { hataTuru: 'sunucu_hatasi', httpDurum: 503 }), 4000);

    // Başarı sayacı sıfırlar
    soguma.basariKaydet('h1');
    assert.equal(soguma.sogumadaMi('h1'), false);
    assert.equal(soguma.durumOzeti('h1').ardisikHata, 0);

    // Retry-After önceliklidir
    assert.equal(soguma.hataKaydet('h2', { hataTuru: 'hiz_siniri', httpDurum: 429, retryAfterMs: 5000 }), 5000);

    // Yapılandırma hatası uzun soğuma alır
    assert.equal(
      soguma.hataKaydet('h3', { hataTuru: 'yapilandirma_hatasi', httpDurum: 401, yapilandirmaHatasi: true }),
      60000
    );
  });

  it('tahminiTokenHesapla: mesajlar ve araç şemalarını yaklaşık token olarak hesaplar', () => {
    const kisa = tahminiTokenHesapla({
      messages: [{ role: 'user', content: 'Merhaba dünya' }],
    });
    const uzun = tahminiTokenHesapla({
      messages: [{ role: 'user', content: 'a'.repeat(3500) }],
      tools: [{ type: 'function', function: { name: 'oku', parameters: { type: 'object' } } }],
    });
    assert.ok(kisa > 0 && kisa < 50);
    assert.ok(uzun >= 1000);
  });

  it('akistan: boş delta, anlamlı delta, tool_calls ve SseAyristirici doğru çalışır', () => {
    assert.equal(anlamliDeltaVarMi({ choices: [{ delta: { role: 'assistant', content: '' } }] }), false);
    assert.equal(anlamliDeltaVarMi({ choices: [{ delta: { content: '   ' } }] }), false);
    assert.equal(anlamliDeltaVarMi({ choices: [{ delta: { content: 'Selam' } }] }), true);
    assert.equal(anlamliDeltaVarMi({ choices: [{ delta: { reasoning_content: 'Düşünüyorum' } }] }), true);
    assert.equal(
      anlamliDeltaVarMi({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1' }] } }] }),
      true
    );

    assert.equal(
      streamOlmayanYanitKontrol({ choices: [{ message: { role: 'assistant', content: '' } }] }).gecerli,
      false
    );
    assert.equal(
      streamOlmayanYanitKontrol({
        choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] } }],
      }).gecerli,
      true
    );

    const yeniden = modelAlaniYenidenYaz({ id: '1', model: 'gercek-model' }, 'lead');
    assert.equal(yeniden.model, 'lead');

    const ayristirici = new SseAyristirici();
    const parca1 = ayristirici.besle(': yorum\n\ndata: {"a":1}\n');
    assert.equal(parca1.length, 1);
    assert.equal(parca1[0].tur, 'yorum');
    const parca2 = ayristirici.besle('\ndata: [DONE]\n\n');
    assert.equal(parca2.length, 2);
    assert.equal(parca2[0].veri, '{"a":1}');
    assert.equal(parca2[1].tur, 'done');
  });

  it('konsolSatiriBicimle: video çekimine uygun kısa geçiş satırı üretir', () => {
    const satir = konsolSatiriBicimle({
      sanalModel: 'lead',
      sonuc: 'basarili',
      toplamSureMs: 1800,
      denemeler: [
        { hedef: 'nvidia/kimi', durum: 'basarisiz', httpDurum: 429, hataTuru: 'hiz_siniri' },
        { hedef: 'unorouter/kimi', durum: 'basarili', httpDurum: 200, hataTuru: null },
      ],
    });
    assert.equal(satir, 'lead → nvidia/kimi 429 → unorouter/kimi ✓ 1.8 sn');
  });
});

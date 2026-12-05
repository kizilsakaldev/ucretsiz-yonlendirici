import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

/**
 * Harici openssl ikilisine gerek kalmadan test için anlık kendinden imzalı
 * X.509 sertifikası üretir (Node.js TLS doğrulama hatası testi için).
 */
function kendindenImzaliSertifikaUret() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' });

  const derUzunluk = (len) => {
    if (len < 0x80) return Buffer.from([len]);
    const baytlar = [];
    let v = len;
    while (v > 0) {
      baytlar.unshift(v & 0xff);
      v >>= 8;
    }
    return Buffer.from([0x80 | baytlar.length, ...baytlar]);
  };
  const der = (tag, icerik) => Buffer.concat([Buffer.from([tag]), derUzunluk(icerik.length), icerik]);
  const seq = (...parcalar) => der(0x30, Buffer.concat(parcalar));
  const set = (...parcalar) => der(0x31, Buffer.concat(parcalar));
  const int = (buf) => der(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), buf]) : buf);
  const oid = (baytlar) => der(0x06, Buffer.from(baytlar));
  const nullTag = () => Buffer.from([0x05, 0x00]);
  const utf8 = (metin) => der(0x0c, Buffer.from(metin, 'utf8'));
  const utcTime = (metin) => der(0x17, Buffer.from(metin, 'ascii'));
  const bitString = (buf) => der(0x03, Buffer.concat([Buffer.from([0x00]), buf]));

  // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
  const sha256RsaAlg = seq(oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), nullTag());
  // CN=localhost (OID 2.5.4.3)
  const isim = seq(set(seq(oid([0x55, 0x04, 0x03]), utf8('localhost'))));
  const gecerlilik = seq(utcTime('250101000000Z'), utcTime('350101000000Z'));
  const seri = int(crypto.randomBytes(8));

  const tbs = seq(seri, sha256RsaAlg, isim, gecerlilik, isim, spki);
  const imza = crypto.sign('sha256', tbs, privateKey);
  const sertifikaDer = seq(tbs, sha256RsaAlg, bitString(imza));

  const base64 = sertifikaDer.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${base64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function govdeOku(req) {
  return new Promise((resolve, reject) => {
    const parcalar = [];
    req.on('data', (c) => parcalar.push(c));
    req.on('end', () => resolve(Buffer.concat(parcalar).toString('utf8')));
    req.on('error', reject);
  });
}

function sseYaz(res, nesne) {
  res.write(`data: ${JSON.stringify(nesne)}\n\n`);
}

/**
 * Standart metin yanıtı gönderir (stream veya stream olmayan).
 */
export function metinYanitiGonder(res, { model, stream, metin, reasoning = null, onBosDelta = false, gecikmeMs = 0 }) {
  const id = `chatcmpl-sahte-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);

  const calistir = () => {
    if (res.writableEnded || res.destroyed) return;
    if (!stream) {
      const govde = {
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: metin },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(govde));
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    if (onBosDelta) {
      res.write(': SAHTE HAZIRLANIYOR\n\n');
      sseYaz(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
      });
    }

    if (reasoning) {
      sseYaz(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { reasoning_content: reasoning }, finish_reason: null }],
      });
    }

    const orta = Math.max(1, Math.floor(metin.length / 2));
    sseYaz(res, {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content: metin.slice(0, orta) }, finish_reason: null }],
    });
    if (metin.length > orta) {
      sseYaz(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { content: metin.slice(orta) }, finish_reason: null }],
      });
    }
    sseYaz(res, {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    });
    res.write('data: [DONE]\n\n');
    res.end();
  };

  if (gecikmeMs > 0) {
    setTimeout(calistir, gecikmeMs);
  } else {
    calistir();
  }
}

/**
 * OpenAI tool_calls yanıtı gönderir (faz2/proxy/sahte.mjs biçimiyle uyumlu).
 */
export function aracCagrisiGonder(res, { model, stream, callId = 'call_test_1', toolName = 'write', argsObj = { filePath: 'adim1.txt', content: 'adim1.txt\n' } }) {
  const id = `chatcmpl-tool-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const argumentsJson = JSON.stringify(argsObj);

  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id,
      object: 'chat.completion',
      created,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: callId,
                type: 'function',
                function: { name: toolName, arguments: argumentsJson },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
    }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  sseYaz(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: 'function',
              function: { name: toolName, arguments: '' },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  });

  const yari = Math.max(1, Math.floor(argumentsJson.length / 2));
  sseYaz(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [{ index: 0, function: { arguments: argumentsJson.slice(0, yari) } }],
        },
        finish_reason: null,
      },
    ],
  });

  sseYaz(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [{ index: 0, function: { arguments: argumentsJson.slice(yari) } }],
        },
        finish_reason: null,
      },
    ],
  });

  sseYaz(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
  });
  res.write('data: [DONE]\n\n');
  res.end();
}

/**
 * HTTP 200 boş içerik yanıtı gönderir (faz2/proxy/sahte.mjs senaryo d).
 */
export function bos200Gonder(res, { model, stream, icerik = '' }) {
  const id = `chatcmpl-bos-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id,
      object: 'chat.completion',
      created,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: icerik }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 0, total_tokens: 20 },
    }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  sseYaz(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: { role: 'assistant', content: icerik }, finish_reason: null }],
  });
  sseYaz(res, {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  });
  res.write('data: [DONE]\n\n');
  res.end();
}

/**
 * Akış ortasında soketi koparır (faz2/proxy/sahte.mjs senaryo e).
 * `ilkDeltaOncesi: true` ise anlamlı delta göndermeden koparır.
 */
export function akisKopmaGonder(req, res, { model, stream, ilkDeltaOncesi = false }) {
  const id = `chatcmpl-kopma-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);

  if (!stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"id":"' + id + '","choices":[{"message":{"content":"yarim');
    setTimeout(() => {
      try { res.destroy(); } catch {}
      try { req.socket.destroy(); } catch {}
    }, 25);
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  if (ilkDeltaOncesi) {
    sseYaz(res, {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
    });
  } else {
    sseYaz(res, {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'adim2.txt dosyasını ' }, finish_reason: null }],
    });
    sseYaz(res, {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { content: 'oluşturuyorum...' }, finish_reason: null }],
    });
  }

  setTimeout(() => {
    try { res.destroy(); } catch {}
    try { req.socket.destroy(); } catch {}
  }, 30);
}

/**
 * Yerel sahte OpenAI-uyumlu sağlayıcı başlatır (internet erişimi yok).
 *
 * @param {{
 *   ad?: string,
 *   tls?: boolean,
 *   isleyici: (ctx: {
 *     req: http.IncomingMessage,
 *     res: http.ServerResponse,
 *     govde: Record<string, any>,
 *     basliklar: http.IncomingHttpHeaders,
 *     istekSayisi: number
 *   }) => void | Promise<void>
 * }} secenekler
 */
export async function sahteSaglayiciBaslat(secenekler) {
  const alinanIstekler = [];
  let istekSayisi = 0;

  const istekIsleyici = async (req, res) => {
    const raw = await govdeOku(req);
    let govde = {};
    try { govde = JSON.parse(raw || '{}'); } catch {}
    istekSayisi += 1;
    alinanIstekler.push({
      istekNo: istekSayisi,
      url: req.url,
      metod: req.method,
      basliklar: { ...req.headers },
      govde,
    });
    await secenekler.isleyici({
      req,
      res,
      govde,
      basliklar: req.headers,
      istekSayisi,
    });
  };

  const server = secenekler.tls
    ? https.createServer(kendindenImzaliSertifikaUret(), istekIsleyici)
    : http.createServer(istekIsleyici);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const adres = /** @type {import('node:net').AddressInfo} */ (server.address());
  const protokol = secenekler.tls ? 'https' : 'http';

  return {
    ad: secenekler.ad || 'sahte',
    port: adres.port,
    baseURL: `${protokol}://127.0.0.1:${adres.port}/v1`,
    alinanIstekler,
    istekSayisiAl: () => istekSayisi,
    kapat() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    },
  };
}

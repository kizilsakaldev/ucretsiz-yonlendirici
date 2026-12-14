# Ücretsiz Yönlendirici

OpenCode ve OpenChamber için ücretsiz OpenAI-uyumlu modellerle sağlam çalışan, **sıfır npm bağımlılıklı**, yerel yedekleme yönlendiricisi (**failover router**).

```text
lead → nvidia/kimi-k3.1-pro 503 → nvidia/mistral-large-4 ✓ 4.2 sn
```

---

## Ne Çözer? (OpenChamber v2.9 Canlı Test Bulguları)

OpenChamber v2.9 (gömülü OpenCode 2.4.4) yerleşik **Limit Failover** eklentisi yalnızca uzun (`Retry-After >= 60 sn`) `429` ve kota hatalarında tek sıçramalı geçiş yapar. Sahte yerel sağlayıcıyla yapılan canlı testlerde diğer gerçek dünya arızalarında oturumların takıldığı veya sessizce yarım kaldığı mekanik olarak gözlemlendi:

| Canlı Test Senaryosu | OpenChamber v2.9 Yerleşik Failover | Ücretsiz Yönlendirici |
| :--- | :--- | :--- |
| `429` + `Retry-After: 120` | Geçiş yapar (~15–78 ms) | Sıradaki hedefe geçer; hedefi 120 sn soğutur |
| `429` + `Retry-After: 5` (kısa limit) | **Geçiş yok** — retry döngüsünde takıldı | **Anında sıradaki hedefe geçer**; hedefi 5 sn soğutur |
| HTTP `503` / `5xx` | **Geçiş yok** — tekrar deneyip tıkandı | **Anında sıradaki hedefe geçer**; üstel soğuma uygular |
| HTTP `200` boş içerik (`""`) | **Sessiz başarısızlık** — iş yapılmadan `succeeded` bitti | **Başarısız sayar**, sessizce sıradaki hedefe geçer |
| Akış (stream) ortası kopma | **Geçiş yok** — oturuma yarım hata mesajları birikti | İlk delta öncesi **sessiz geçiş**; sonrası **temiz SSE hata + soğuma** |
| Yavaş/takılan model (TTFT) | Dakikalarca bekleyip zaman aşımına düşer | Ayarlanabilir **TTFT (varsayılan 45 sn)** sonunda sıradakine geçer |
| Çoklu (3+) rol bazlı zincir | Yalnız tek global `fallbackModel` | `lead`, `isci-kod`, `isci-hizli` gibi bağımsız sanal model zincirleri |

Tüm zincir tükendiğinde yönlendirici istemciye bilinçli olarak **`HTTP 429` + `Retry-After: 120`** döner. Böylece OpenChamber'ın yerleşik `fallbackModel` katmanı (ör. OpenCode Zen ücretsiz yedeği) son güvenlik ağı olarak otomatik tetiklenir.

---

## Özellikler

- **Sıfır bağımlılık:** Yalnızca yerleşik `node:*` modülleri, **Node.js 20+**.
- **Bağlam korunumu:** İsteğin tamamı (`messages`, `tools`, `tool_choice`, `temperature`, vb.) sıradaki hedefe birebir iletilir; yalnız `model` alanı değiştirilir.
- **İlk anlamlı delta tamponlaması:** Akışlı (`stream: true`) yanıtlarda ilk anlamlı içerik, `reasoning`/`reasoning_content` veya `tool_calls` parçası gelene kadar tamponlanır. O ana kadarki hatalarda istemciye tek bayt yansıtmadan sıradaki hedefe geçilir.
- **Araç çağrısı (`tool_calls`) ve SSE uyumu:** OpenAI stream/non-stream biçimini korur, dönen `model` alanını istemcinin istediği sanal model adıyla yeniden yazar.
- **Bağlam taşması koruması:** İsteğin tahmini token sayısı hedefin `maxBaglam` değerini aşıyorsa o hedef soğutulmadan atlanır.
- **Gizlilik ve güvenlik:** API anahtarları **yalnızca ortam değişkenlerinden** (`apiKeyEnv`) okunur; ham `apiKey` alanı yapılandırmada reddedilir. JSONL loglarına mesaj içeriği, yanıt metni veya anahtar asla yazılmaz.

---

## Ajana kurdur (tek mesaj)

Adımlarla tek tek uğraşmak istemiyorsan Claude Code, Codex ya da OpenCode gibi bir kodlama ajanına şunu yaz:

```text
https://github.com/kizilsakaldev/ucretsiz-yonlendirici deposundaki AJANLA-KURULUM.md dosyasını oku ve oradaki adımlarla Ücretsiz Yönlendirici'yi bilgisayarıma kur. API anahtarlarımı isteme, onları OpenChamber'a ben gireceğim.
```

Ajan Node sürümünü kontrol eder, depoyu alır, testleri çalıştırır, kısayolu oluşturup yönlendiriciyi başlatır. Anahtarları ve zincir seçimini sen yaparsın. Adımlar: [AJANLA-KURULUM.md](AJANLA-KURULUM.md)

## Hızlı Başlangıç (arayüz ile)

0. **İndir.** Bilgisayarında Node.js 20 ya da üstü olsun (`node -v` ile bakabilirsin). Bu sayfada yeşil **Code** düğmesi › **Download ZIP** ile indirip bir klasöre çıkar ya da `git clone` ile al. Başka bağımlılık yok, `npm install` gerekmez.
1. **Sağlayıcıları OpenChamber'da ekle.** Ayarlar › Sağlayıcılar'dan NVIDIA, OpenRouter, OpenCode Zen, Kilo gibi sağlayıcıları ve anahtarlarını OpenChamber'a gir. Yönlendirici onları OpenCode'un kendi kayıtlarından (`auth.json`, `opencode.json`, model kataloğu) okur. Yönlendiriciye ayrıca anahtar girmen gerekmez; anahtarlar arayüze hiç gelmez.
2. **Başlat.** Windows'ta `windows` klasöründeki `kisayol-olustur.cmd` dosyasına çift tıkla; masaüstüne **Ücretsiz Yönlendirici** kısayolu koyar. Kısayol sunucuyu pencere açmadan arka planda başlatır (zaten çalışıyorsa yeniden başlatmaz) ve kontrol arayüzünü açar: `http://127.0.0.1:43100/`. Diğer sistemlerde: `node src/sunucu.mjs --config yonlendirici.json --olustur`.
3. **Zincirleri kur.** Sağdaki listede ücretsiz modeller görünür (fiyatı sıfır olan ya da adında `free` geçenler). **Canlı kontrol et** her sağlayıcının güncel listesini çeker. Bir modeli `lead`, `isci-kod` ya da `isci-hizli` zincirine ekle, ↑ ↓ ile sırala, **Kaydet ve uygula**. Yeni sıralama anında geçerli olur.
4. **OpenChamber'a bağla.** Proje klasörünü yazıp **Bu projeye bağla**: projenin `opencode.json` dosyasına **Ücretsiz Yönlendirici** sağlayıcısı ve **OpenCode devir eklentisi** eklenir (önceki dosya yedeklenir). Eklentiyi ayrıca kurman gerekmez. OpenChamber'da lider için `lead`, işçiler için `isci-kod` / `isci-hizli` modelini seç.

### OpenCode devir eklentisi (kurulumla birlikte gelir)

OpenCode Zen'in ücretsiz modelleri yalnız OpenCode'un içinden çalışır; aynı anahtarla dışarıdan atılan istek reddedilir, yani yönlendirici bu modellere kendisi ulaşamaz. Bu yüzden depoda küçük bir eklenti var: `src/opencode-eklenti/`. Zincirde sıra bir Zen modeline (ya da "doğrudan" işaretli bir hedefe) gelince yönlendirici isteği göndermez, OpenCode'a "bunu sen devral" der; eklenti oturumu o modele geçirip isteği tekrarlatır. O model de düşerse eklenti yönlendiriciye haber verir, model soğumaya alınır ve oturum rolün zincirine geri döner. Oturum aynı kalır, yalnız modelin adı değişir.

- **Kurulum:** **Bu projeye bağla** (ya da genel bağlama) eklentinin klasör yolunu `opencode.json` içindeki `plugins` listesine (eski şemada `plugin`) kendisi yazar. Elle eklemek istersen: `"plugins": ["<depo klasörü>/src/opencode-eklenti"]`.
- **Etkinleşme:** OpenChamber'ı (OpenCode'u) bağlamadan sonra yeniden başlat. Eklenti açılışta yönlendiriciye kendini bildirir; görülmezse yönlendirici Zen hedeflerini atlayıp sıradakine geçer, iş durmaz.
- **Depo klasörünü taşıma:** Eklenti yolu depo klasörüne bağlıdır. Klasörü taşırsan **Bu projeye bağla**'ya bir kez daha bas.


Zincirdeki bir hedef OpenCode sağlayıcısına bağlanabilir; adres ve anahtar oradan gelir:

```json
{ "opencodeSaglayici": "nvidia", "model": "moonshotai/kimi-k3.1-pro", "maxBaglam": 1000000 }
```

Kontrol arayüzü yalnız `127.0.0.1`/`localhost` üzerinden açılır; değiştirme istekleri yalnız arayüzün kendi sayfasından kabul edilir (başka bir web sitesi ayarlara dokunamaz).

---

## Kurulum ve Çalıştırma

1. Örnek yapılandırmayı kopyalayın (yerel `yonlendirici.json` dosyası `.gitignore` içindedir):

```bash
cp yonlendirici.ornek.json yonlendirici.json
```

2. Kullanacağınız sağlayıcıların API anahtarlarını ortam değişkeni olarak tanımlayın:

**PowerShell:**
```powershell
$env:NVIDIA_API_KEY = "..."
$env:OPENROUTER_API_KEY = "..."
node src/sunucu.mjs --config yonlendirici.json
```

**Bash / Zsh:**
```bash
export NVIDIA_API_KEY="..."
export OPENROUTER_API_KEY="..."
node src/sunucu.mjs --config yonlendirici.json
```

Varsayılan dinleme adresi: `http://127.0.0.1:43100`.

### CLI Seçenekleri

```text
node src/sunucu.mjs --config yonlendirici.json [seçenekler]

  -c, --config <dosya>   Yapılandırma JSON dosyası (varsayılan: yonlendirici.json)
      --host <adres>     Dinleme adresi (varsayılan: 127.0.0.1)
  -p, --port <port>      Dinleme portu (varsayılan: 43100)
      --log-file <dosya> JSONL log dosyasını geçersiz kılar
  -h, --help             Yardım metni
```

---

## OpenCode ve OpenChamber'a Bağlama

OpenChamber v2.9'un gömülü OpenCode `2.4.4` sunucusu proje dizinindeki v2 `providers` şemalı `opencode.json` dosyasını doğrudan okur; global ayarlarınıza dokunmanız gerekmez.

Projenizin köküne [`ornekler/opencode.json`](ornekler/opencode.json) dosyasını kopyalayarak bağlayabilirsiniz:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "yerel-yonlendirici": {
      "name": "Ücretsiz Yönlendirici (Yerel)",
      "package": "aisdk:@ai-sdk/openai-compatible",
      "settings": {
        "baseURL": "http://127.0.0.1:43100/v1",
        "apiKey": "yerel-sabit-anahtar"
      },
      "models": {
        "lead": {
          "modelID": "lead",
          "name": "Lead (Yedeklemeli Zincir)",
          "limit": { "context": 1000000, "output": 32768 },
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "cost": { "input": 0, "output": 0 }
        },
        "isci-kod": {
          "modelID": "isci-kod",
          "name": "İşçi Kod (Yedeklemeli Zincir)",
          "limit": { "context": 256000, "output": 16384 },
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "cost": { "input": 0, "output": 0 }
        },
        "isci-hizli": {
          "modelID": "isci-hizli",
          "name": "İşçi Hızlı (Yedeklemeli Zincir)",
          "limit": { "context": 128000, "output": 8192 },
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "cost": { "input": 0, "output": 0 }
        }
      }
    }
  }
}
```

> **İki katmanlı koruma ipucu:** OpenChamber ayarlarında `fallbackModel` olarak ayrı bir son yedek (ör. OpenCode Zen ücretsiz modeli) tanımlarsanız, yerel yönlendiricideki tüm zincir tükendiğinde dönen `429 Retry-After: 120` yanıtı OpenChamber Limit Failover'ı otomatik devreye sokar.

---

## Örnek Zincir Yapılandırması

[`yonlendirici.ornek.json`](yonlendirici.ornek.json) yer tutucu modellerle gelir; kendi seçtiğiniz sağlayıcı ve model kimlikleriyle güncelleyebilirsiniz:

```json
{
  "modeller": {
    "lead": {
      "aciklama": "Büyük bağlamlı orkestratör zinciri",
      "hedefler": [
        {
          "saglayici": "nvidia",
          "baseURL": "https://integrate.api.nvidia.com/v1",
          "apiKeyEnv": "NVIDIA_API_KEY",
          "model": "kimi-k3.1-pro",
          "maxBaglam": 1000000
        },
        {
          "opencodeSaglayici": "opencode",
          "model": "deepseek-v4.1-flash-free",
          "maxBaglam": 1000000
        },
        {
          "saglayici": "openrouter",
          "baseURL": "https://openrouter.ai/api/v1",
          "apiKeyEnv": "OPENROUTER_API_KEY",
          "model": "nemotron-3-ultra:free",
          "ekstraBasliklar": { "X-Title": "ucretsiz-yonlendirici" },
          "maxBaglam": 1000000
        }
      ]
    }
  }
}
```

---

## Geçiş Kuralları ve Uç Noktalar

### HTTP Uç Noktaları

- `POST /v1/chat/completions` — OpenAI uyumlu sohbet tamamlama (`stream: true` ve `false`)
- `GET /v1/models` — Tanımlı sanal modeller listesi
- `GET /saglik` — Her hedefin durumu (`hazir`, `sogumada`, `eksik_anahtar`), kalan soğuma süresi ve son hata
- `GET /istatistik` — Toplam istek, geçişli başarı, hedef bazlı deneme/süre/hata dağılımı
- `GET /` — Kontrol arayüzü; `/api/*` uç noktaları yalnız bu arayüz içindir

### Geçiş Tablosu

| Durum | Davranış | Soğuma |
| :--- | :--- | :--- |
| `429` (`Retry-After` süresi fark etmez) | Sıradaki hedef | `Retry-After` başlığı/gövdesi, yoksa üstel |
| `408`, `409`, `5xx`, ağ/bağlantı, TLS hatası | Sıradaki hedef | Üstel artış (`15 sn → 30 sn → ... → 300 sn`) |
| `200` ama boş içerik (metin ve `tool_calls` yok) | Başarısız say, sıradaki hedef | Üstel artış |
| TTFT zaman aşımı (varsayılan 45 sn) | İsteği kes, sıradaki hedef | Üstel artış |
| Akışta ilk delta **öncesi** kopma / SSE içi `error` | Sessizce sıradaki hedef | Üstel artış |
| Akışta ilk delta **sonrası** kopma | Yarım yanıt uydurmadan SSE `error` dön | Üstel artış (sonraki deneme bu hedefi atlar) |
| `400`, `401`, `403`, `404` | Hedef yapılandırma hatası: uyar + sıradaki hedef | Uzun soğuma (varsayılan 600 sn) |
| Eksik ortam değişkeni (`apiKeyEnv`) | Uyar + hedefi atla | Soğutulmaz (anahtar eklenince hazır olur) |
| Bağlam taşması (`maxBaglam < tahmini istek`) | İstek atmadan hedefi atla | Soğutulmaz (küçük istekler için açık kalır) |
| Tüm hedefler tükendi | İstemciye `429` + `Retry-After: 120` | — |

### Gözlemlenebilirlik

- **Konsol çıktısı:** Her istek tek satırda özetlenir:
  `lead → nvidia/kimi-k3.1-pro 503 → nvidia/mistral-large-4 ✓ 4.2 sn`
- **JSONL log:** Her istekte yalnız meta veriler (`zaman`, `istekId`, `sanalModel`, `akis`, `tahminiToken`, `sonuc`, `secilenHedef`, `toplamSureMs`, `denemeler`) yazılır. **Mesaj içeriği, araç argümanları, model yanıtı ve API anahtarları asla loglanmaz.**

---

## Testler

Tüm testler yalnız yerel sahte sağlayıcılarla (internet erişimi olmadan) çalışır:

```bash
npm test
# veya
node --test test/*.test.mjs
```

---

## Bilinen Sınırlar

1. **İlk delta sonrası geçiş yapılamaz:** Akış (`stream: true`) modunda ilk anlamlı parça istemciye yazıldıktan sonra bağlantı koparsa, yanıt yarıda kalmış olacağından yönlendirici metin uydurmaz; düzgün bir SSE hata olayı döndürür ve hedefi soğumaya alır (istemcinin bir sonraki denemesi otomatik sıradaki hedefe gider).
2. **Yaklaşık bağlam tahmini:** Sıfır bağımlılık gereği gerçek tokenizer yerine ~3.5 karakter/token + mesaj ek yükü yaklaşımı kullanılır; `maxBaglam` sınırına çok yakın durumlarda küçük sapmalar olabilir.
3. **Bellek içi soğuma durumu:** Soğuma süreleri ve istatistikler bellek içinde tutulur; süreç yeniden başlatıldığında sıfırlanır.
4. **API kapsamı:** Yalnızca OpenAI Chat Completions (`POST /v1/chat/completions`) ve `GET /v1/models` uç noktalarını destekler (OpenAI Responses API veya Anthropic Messages biçimi kapsam dışıdır).

---

## English Summary

**ucretsiz-yonlendirici** is a zero-dependency, local, OpenAI-compatible failover router built for **OpenCode** and **OpenChamber** free-tier model pools (Node.js 20+, MIT licensed).

- **Why:** OpenChamber v2.9's built-in Limit Failover only switches on long (`>= 60s`) HTTP `429` and quota errors, leaving short `429`, `503`/`5xx`, empty `200` responses, TTFT stalls, and mid-stream drops unhandled.
- **How it works:** Exposes virtual models (`lead`, `isci-kod`, `isci-hizli`) on `http://127.0.0.1:43100/v1`, forwards full request context (`messages`, `tools`) unchanged down an ordered provider chain, buffers streaming responses until the first meaningful delta (`content`, `reasoning`, or `tool_calls`), applies per-target cooldowns (`Retry-After` / exponential backoff / long config-error cooldown), skips targets whose `maxBaglam` is smaller than the estimated prompt size, and returns `HTTP 429` with `Retry-After: 120` when a chain is exhausted so OpenChamber's built-in fallback can take over.
- **Quick start:** Copy `yonlendirici.ornek.json` to `yonlendirici.json`, export your provider API keys as environment variables, run `node src/sunucu.mjs --config yonlendirici.json`, and point your project `opencode.json` (see `ornekler/opencode.json`) to `http://127.0.0.1:43100/v1`.
- **Tests:** Run `npm test` (`node --test test/*.test.mjs`) — 100% offline with local mock providers.

## Lisans

[MIT](LICENSE)

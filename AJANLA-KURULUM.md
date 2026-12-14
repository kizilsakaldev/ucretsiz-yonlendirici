# Ajanla kurulum (Claude Code, Codex, OpenCode…)

Bu dosya, kurulumu bir kodlama ajanına yaptırmak isteyenler içindir. Ajan bu adımları sırayla uygular. API anahtarlarını ajana verme: anahtarları sen OpenChamber'ın Ayarlar › Sağlayıcılar kısmına girersin, yönlendirici onları oradan okur.

## Ajanın yapacakları

1. `node -v` ile Node.js sürümünü kontrol et. 20'den küçükse ya da yoksa kullanıcıya Node.js LTS kurmasını söyle ve dur.
2. Depoyu kullanıcının seçtiği bir klasöre al (`git clone` ya da ZIP). `npm install` gerekmez; bağımlılık yok.
3. Depo klasöründe `npm test` çalıştır. Testler yalnız yerel sahte sağlayıcılarla çalışır, internete istek atmaz. Hata varsa kullanıcıya göster ve dur.
4. Windows'ta `windows\kisayol-olustur.cmd` dosyasını çalıştır (masaüstüne **Ücretsiz Yönlendirici** kısayolu gelir), sonra kısayolu ya da `windows\baslat.vbs` dosyasını aç. Diğer sistemlerde: `node src/sunucu.mjs --config yonlendirici.json --olustur`.
5. `http://127.0.0.1:43100/saglik` adresinin cevap verdiğini doğrula ve kullanıcıya kontrol arayüzünün adresini ver: `http://127.0.0.1:43100/`.
6. Kullanıcıya kalan iki adımı söyle: OpenChamber'da sağlayıcı ve anahtar eklemek (henüz eklemediyse), sonra arayüzde zincirleri kurup **Bu projeye bağla** ile projesine bağlamak. Bağlama, OpenCode Zen modellerine geçişi yapan devir eklentisini de (`src/opencode-eklenti`) `opencode.json`'a kendisi ekler; bağladıktan sonra OpenChamber'ı yeniden başlatmasını söyle. Ayrıntı: README › Hızlı Başlangıç ve OpenCode devir eklentisi.

## Ajana yazılacak tek mesaj

```text
https://github.com/kizilsakaldev/ucretsiz-yonlendirici deposundaki AJANLA-KURULUM.md dosyasını oku ve oradaki adımlarla Ücretsiz Yönlendirici'yi bilgisayarıma kur. API anahtarlarımı isteme, onları OpenChamber'a ben gireceğim.
```

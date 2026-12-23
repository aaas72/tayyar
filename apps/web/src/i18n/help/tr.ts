import { ciSuggestedConfig, DEPLOY_LINK_TTL_MINUTES, DEPLOY_OFFLINE_MINUTES, DEVICE_LINK_TOKEN_DAYS, DEVICE_LINK_TTL_MINUTES, PASSWORD_MIN_LENGTH } from "@tayyar/shared";
import type { HelpGuide } from "@/lib/help";

/**
 * The Turkish user guide (the reference). Every label is the one the
 * Turkish interface shows; the English guide (`./en`) has the same groups,
 * section ids and structure. Writing rules: see `@/lib/help`.
 */
const FENCE = "```";

const PAGES_EXAMPLE = `jobs:
  site:
    image: node:22
    steps:
      - npm ci
      - npm run build
    pages:
      path: dist`;

const QUICK_START: HelpGuide["quickStart"] = [
  { id: "giris", title: "Giriş yapın", text: "Size gelen bağlantıdan parolanızı belirleyin." },
  { id: "baglan", title: "Bilgisayarınızı bağlayın", text: "Tek komut; git parola sormaz." },
  { id: "repo", title: "Repo oluşturun", text: "Kendinize ya da projenize." },
  { id: "git", title: "İlk push'u yapın", text: "Clone, commit, push." },
];

const GROUPS: HelpGuide["groups"] = [
  {
    title: "Başlarken",
    sections: [
      {
        id: "giris",
        title: "İlk giriş ve parola",
        summary: "Hesabınızı açma, parola kuralları ve parolanızı unuttuğunuzda yapılacaklar.",
        body: () => `
### Hesabınız nasıl açılır

Hesapları sistem yöneticisi açar; kendiniz kayıt olamazsınız.

1. Yöneticiniz hesabınızı açar.
2. Size bir **parola belirleme bağlantısı** gelir (e-postayla ya da yöneticiden). 24 saat geçerlidir.
3. Bağlantıdan parolanızı belirleyin, sonra **kullanıcı adınız ya da e-postanız** ve parolanızla giriş yapın.

### Parola kuralları

- En az **${PASSWORD_MIN_LENGTH} karakter**.
- "123456" gibi yaygın parolalar kabul edilmez.
- Kullanıcı adınızı içeremez.

> Kolay hatırlanan uzun bir cümle, kısa ve karmaşık bir paroladan daha güvenlidir.

### Parolamı unuttum

Giriş sayfasındaki **Parolamı unuttum** bağlantısını kullanın; e-postanıza 30 dakika geçerli bir bağlantı gelir. Bu bağlantı görünmüyorsa yöneticinize başvurun.

> Parola **sıfırlanınca** tüm oturumlarınız kapanır, erişim token'larınız ve SSH anahtarlarınız silinir. Bilgisayarınızı [yeniden bağlamanız](#baglan) gerekir. Parolanızı Ayarlar'dan (eskisini girerek) değiştirdiğinizde bunlar kalır.

### Oturumlar ve güvenlik bildirimleri

- 8 saat işlem yapmazsanız oturum kapanır.
- Açık oturumlarınızı [Güvenlik ayarları](/settings/security) sayfasındaki **Oturumlar** kartından görüp kapatabilirsiniz.
- Hesabınıza yeni bir erişim token'ı ya da SSH anahtarı eklenince size e-posta gelir. Bunu siz yapmadıysanız hemen parolanızı sıfırlayın.
`,
      },
      {
        id: "baglan",
        title: "Bilgisayarını bağla",
        summary: "Tek komutla git'i kurun: parola sormaz, commit'leriniz hesabınıza bağlanır.",
        body: () => `
Bilgisayarınızdan \`git\` kullanmanın en kolay yolu budur. Token kopyalamak ya da terminale parola yazmak gerekmez.

### Adımlar

1. [Güvenlik ayarları](/settings/security#bilgisayar) sayfasında **Bilgisayarını bağla** düğmesine basın.
2. Çıkan komutu **kopyalayın**.
3. Terminali açın, komutu yapıştırıp Enter'a basın. Windows'ta terminal olarak **Git Bash** kullanın.
4. **✓ Bağlandı** yazısını görünce bitti.

### Komut ne yapar

- Git'teki adınızı ve e-postanızı hesabınızdan alıp ayarlar. Böylece commit'leriniz repo sayfasındaki **Katkıda bulunanlar** kutusunda size bağlanır.
- Bu bilgisayara özel bir erişim anahtarı oluşturur ve sistemin şifre deposuna kaydeder.
- Bundan sonra clone, push ve pull parola sormaz.

> Komut **tek kullanımlıktır** ve **${DEVICE_LINK_TTL_MINUTES} dakika** geçerlidir. Kimseyle paylaşmayın: çalıştıran bilgisayar sizin adınıza push yapabilir.

### Bağlı bilgisayarlar

Bağlanan her bilgisayar [Güvenlik ayarları](/settings/security#bilgisayar) sayfasındaki token listesinde **Bilgisayar: …** adıyla görünür.

- Bir bilgisayarın erişimini kaldırmak için o satırda **İptal et**'e basın.
- Anahtar ${DEVICE_LINK_TOKEN_DAYS} gün geçerlidir. Süresi dolunca aynı adımlarla yeniden bağlayın.
- Aynı bilgisayarı yeniden bağlarsanız eski anahtarının yerini yenisi alır.

### Sorun mu çıktı?

| Gördüğünüz | Ne yapmalı |
|---|---|
| "Kod geçersiz, kullanılmış ya da süresi dolmuş" | Komut tek kullanımlıktır ve ${DEVICE_LINK_TTL_MINUTES} dakikada biter. Sayfadan **Yeni komut oluştur** ile yenisini alın |
| "git kurulu değil" | Önce git'i kurun (git-scm.com), sonra yeni bir komut alıp tekrar deneyin |
| Windows'ta komut çalışmıyor | Komutu PowerShell ya da Komut İstemi'nde değil, **Git Bash**'te çalıştırın |
| Git yine parola soruyor | Repo adresi bu sunucunun adresiyle aynı olmalı. Adresi repo sayfasındaki **Kod** düğmesinden kopyalayın |
| Parolanızı sıfırladınız | Sıfırlama bütün anahtarları siler; bilgisayarınızı yeniden bağlayın |

Komutu kullanamıyorsanız [elle token ya da SSH](#erisim) ile de bağlanabilirsiniz.
`,
      },
      {
        id: "erisim",
        title: "Diğer yollar: token ve SSH",
        summary: "Bilgisayarını bağla komutunu kullanamıyorsanız elle erişim token'ı ya da SSH anahtarı.",
        body: ({ origin, username }) => `
Çoğu kişi için [Bilgisayarını bağla](#baglan) yeterlidir. Aşağıdaki iki yol özel durumlar içindir.

### HTTPS ve elle erişim token'ı

Git parola sorduğunda **hesap parolanız çalışmaz**; yerine bir erişim token'ı girersiniz.

1. [Güvenlik ayarları](/settings/security) sayfasında **Kişisel erişim token'ları** kartına gidin.
2. **Ad** verin (ör. "dizüstü").
3. **Git (HTTPS) erişimi** için **Klonlama, fetch ve push (repository:write)** seçin ve **Token oluştur**'a basın.
4. Token yalnızca bir kez gösterilir; kopyalayın.
5. Git kullanıcı adı sorduğunda kullanıcı adınızı (\`${username}\`), parola sorduğunda token'ı girin.

Windows ve macOS'ta Git bunu ilk seferden sonra hatırlar. Token'ın süresi dolunca (en çok 365 gün) yenisini oluşturun. Kaybettiğiniz token'ı aynı karttan **İptal et** ile kapatın.

Bu yolda git adınızı ve e-postanızı da kendiniz ayarlarsınız:

${FENCE}bash
git config --global user.name "Ad Soyad"
git config --global user.email "hesabinizdaki@eposta"
${FENCE}

### SSH anahtarı

${FENCE}bash
ssh-keygen -t ed25519 -C "dizustu"
cat ~/.ssh/id_ed25519.pub
${FENCE}

Çıkan satırı [SSH anahtarları](/settings/ssh-keys) sayfasında **SSH anahtarı ekle** → **Açık anahtar** alanına yapıştırıp **Ekle**'ye basın.

- Ed25519, ECDSA ve en az 2048 bit RSA kabul edilir.
- SSH adresi repo sayfasında **Kod** → **Klonla** → **SSH** sekmesinde yazar.

### Repo adresi

Her reponun adresi **Kod** düğmesinde hazırdır; **Kopyala** ile alın. HTTPS adresleri şu biçimdedir:

${FENCE}text
${origin}/<kullanıcı-veya-proje>/<repo>.git
${FENCE}
`,
      },
    ],
  },
  {
    title: "Günlük iş",
    sections: [
      {
        id: "repo",
        title: "Repo oluşturma ve roller",
        summary: "Yeni repo açma, birini repoya ekleme ve rollerin ne yapabildiği.",
        body: () => `
### Yeni repo

1. Üst çubuktaki **+** (**Oluştur**) → **Yeni repo**.
2. **Sahip** olarak kendinizi (kişisel) ya da üyesi olduğunuz bir projeyi seçin.
3. **Repo adı** verin ve **Oluştur**'a basın.

- **README dosyasıyla başlat** işaretli kalırsa repo hemen kullanılabilir.
- **Şablon** seçerseniz repo şablonun dosyalarıyla başlar.

Bütün repolar özeldir: yalnızca erişimi olanlar görür.

### Birini repoya eklemek

Repo **Ayarlar** → **Ek erişimler** → **Kullanıcı adı** ve **Rol** → **Ekle**.

Eklediğiniz kişi commit attıkça repo ana sayfasındaki **Katkıda bulunanlar** kutusunda görünür.

### Roller

| Rol | Yapabildikleri |
|---|---|
| Raportör | Okur, klonlar, yorum yapar, issue açar |
| Geliştirici | Ayrıca push eder, pull request açar, onaylar, kural izin veriyorsa merge eder, CI'ı yeniden çalıştırır |
| Bakımcı | Ayrıca sürüm ve etiket, ayarlar, dal koruması ve üyeler |
| Sahip | Ayrıca repoyu siler, taşır, arşivler |

### Repo sayfasında neler var

Repo bölümleri sol menüde, **Bu repo** başlığının altındadır: **Kod**, **Issue'lar**, **Pull request'ler**, **CI**, **Sürümler**, **Güvenlik** ve (yetkiniz varsa) **Ayarlar**.

Ana sayfanın sağ sütununda reponun açıklaması, son sürümü, **Katkıda bulunanlar** ve **Diller** yer alır.
`,
      },
      {
        id: "git",
        title: "Clone, commit, push",
        summary: "Repoyu bilgisayarınıza indirme, değişiklik gönderme ve var olan bir klasörü yükleme.",
        body: ({ origin, username }) => `
Başlamadan önce [bilgisayarınızı bağlayın](#baglan); git parola sormaz ve commit'leriniz hesabınıza bağlanır.

### Var olan bir repoda çalışmak

${FENCE}bash
git clone ${origin}/${username}/ornek.git
cd ornek
# dosyaları değiştirin
git add .
git commit -m "Giriş sayfası eklendi"
git push
${FENCE}

### Bilgisayarınızdaki bir klasörü yeni repoya göndermek

Repoyu README olmadan (boş) oluşturduysanız:

${FENCE}bash
cd proje-klasoru
git init -b main
git add .
git commit -m "İlk commit"
git remote add origin ${origin}/${username}/ornek.git
git push -u origin main
${FENCE}

### Sınırlar

- Tek bir push en çok 2 GB.
- Tarayıcıdan yüklemede dosya başına en çok 10 MB.
`,
      },
      {
        id: "tarayici",
        title: "Tarayıcıdan düzenleme ve yükleme",
        summary: "Git kurmadan dosya düzenleme, ekleme ve yükleme.",
        body: () => `
Git kurmadan da çalışabilirsiniz.

### Bir dosyayı değiştirmek

1. Dosyayı açın ve **Dosyayı düzenle** (kalem) düğmesine basın.
2. Değişikliği yapın, **Değişiklikleri kaydet…**'e basın.
3. **Commit mesajı** yazın ve nereye gideceğini seçin.

### Dosya eklemek ya da yüklemek

Klasör görünümünde **Dosya ekle** → **Yeni dosya oluştur** ya da **Dosya yükle**. Dosya ve klasörleri sürükleyip bırakabilirsiniz.

### Kaydederken iki seçenek

- **Doğrudan … dalına commit et**: değişiklik hemen o dala girer.
- **Bu commit için yeni bir dal oluştur ve pull request aç**: değişiklik inceleme için bekler.

> Korumalı dallarda doğrudan commit seçeneği kapalıdır; değişiklik [pull request](#pr) ile gelir.

### Sınırlar

Dosya başına 10 MB; bir kayıtta en çok 25 MB ve 100 dosya.
`,
      },
      {
        id: "pr",
        title: "Pull request ve inceleme",
        summary: "Değişikliği bir dalda yapıp gözden geçirtme, önerme ve birleştirme.",
        body: () => `
Değişiklikleri doğrudan \`main\`'e değil, bir dalda yapıp pull request (PR) ile birleştirirsiniz. Böylece birleşmeden önce başkası gözden geçirir.

### 1. Dal açıp gönderin

${FENCE}bash
git switch -c giris-sayfasi
# değişiklik, commit
git push -u origin giris-sayfasi
${FENCE}

### 2. Pull request açın

1. Repo → **Pull request'ler** → **Yeni pull request**.
2. **Taban (base)** \`main\`, **Karşılaştırılan (head)** sizin dalınız → **Karşılaştır**.
3. **Başlık** ve açıklama yazın → **Pull request oluştur**. Henüz hazır değilse **Taslak olarak aç**.
4. Sağdaki **İnceleyenler** bölümünden **Ekle** ile inceleyecek kişiyi seçin.

### 3. İnceleme

1. **Değişen dosyalar** sekmesinde satır numarasının yanındaki **+** ile yorum yazın → **İncelemeye ekle**.
2. Bitince **İncelemeyi tamamla**'ya basın.
3. **Yorum**, **Onayla** ya da **Değişiklik iste** seçip **İncelemeyi gönder**'e basın.

### Kod önerisi

Satır yorumuna bir \`suggestion\` bloğu yazarsanız yazar tek tıkla uygulayabilir:

~~~~markdown
${FENCE}suggestion
const baslik = "Hoş geldiniz";
${FENCE}
~~~~

Yazar **Öneriyi uygula**'ya basar; birden çok öneri için **Topluya ekle** → **Önerileri commit et**.

### 4. Merge

**Sohbet** sekmesinin altında **Merge commit oluştur** ya da **Squash ve merge** seçip **Pull request'i merge et**'e basın.

> Düğme kapalıysa üstündeki liste nedenini söyler: eksik onay, değişiklik isteği, kod sahibi onayı, başarısız CI kontrolü ya da çakışma.

### Issue'yu otomatik kapatmak

PR açıklamasına \`Closes #12\` (ya da \`fixes #12\`, \`kapatır #12\`) yazarsanız PR varsayılan dala merge edilince 12 numaralı issue kapanır.
`,
      },
      {
        id: "koruma",
        title: "Dal koruması ve kod sahipleri",
        summary: "Önemli dalları koruma ve dosyalara sorumlu atama.",
        body: () => `
### Dal koruması

Bakımcılar **Ayarlar** → **Dal koruma** ile bir dalı (ör. \`main\`) koruyabilir. Seçilebilen kurallar:

- Değişiklikler yalnızca pull request ile gelir.
- Belirli sayıda onay gerekir.
- Seçilen CI kontrolleri geçmelidir.
- Kod sahibinin onayı gerekir.
- Force push ve dal silme yasaktır.

### Kod sahipleri (CODEOWNERS)

Hangi dosyalardan kimin sorumlu olduğunu \`.tayyar/CODEOWNERS\` dosyasına yazarsınız (\`.github/CODEOWNERS\`, \`CODEOWNERS\` ve \`docs/CODEOWNERS\` da olur). Bu dosyalara dokunan PR'larda sahipler otomatik olarak inceleyen eklenir.

${FENCE}text
# desen            sahipler
*                  @ayse
/web/              @mehmet @zeynep
*.sql              @veritabani-sorumlusu
${FENCE}

- Desenler \`.gitignore\` gibidir.
- Birden çok satır uyarsa **en alttaki** geçerlidir.
- Takım adları (\`@org/takim\`) ve e-posta adresleri desteklenmez.
`,
      },
      {
        id: "issue",
        title: "Issue'lar, bahsetme, bildirimler",
        summary: "İş takibi, birinden bahsetme ve bildirim ayarları.",
        body: () => `
### Issue açmak ve kapatmak

1. Repo → **Issue'lar** → **Yeni issue**.
2. Sağ taraftan **Atananlar** ve **Etiketler**'i seçin.
3. İş bitince **Tamamlandı olarak kapat** ya da **Planlanmadı olarak kapat**.

### Bahsetme ve bağlantılar

- \`@kullanici-adi\` yazarak birinden bahsedersiniz; kişi konuyu görebiliyorsa bildirim alır.
- \`#12\` yazarsanız 12 numaralı issue ya da PR'a bağlantı olur.

### Bildirimler

Zil simgesi okunmamış bildirimleri gösterir: inceleme isteği, yorum, onay, merge, size atanan issue, başarısız CI çalıştırması, yeni güvenlik uyarısı.

E-posta almak istemiyorsanız [Bildirim ayarları](/settings/notifications) sayfasında **Bildirimleri e-postayla da gönder** işaretini kaldırın.
`,
      },
      {
        id: "arama",
        title: "Arama ve kısayollar",
        summary: "Kodda arama, hızlı dosya bulma ve satır geçmişi.",
        body: () => `
### Kısayollar

| Tuş | Ne yapar |
|---|---|
| **/** | Arama kutusuna gider. Bir repodayken o repoda, değilse erişiminiz olan bütün repolarda arar |
| **t** | Repoda dosya adıyla hızlı dosya bulmayı açar |

### Arama ifadeleri

| İfade | Anlamı |
|---|---|
| \`"tam ifade"\` | Kelimeler yan yana ve bu sırayla |
| \`repo:ad\` | Yalnızca o repoda |
| \`path:src/\` | Yalnızca o klasörde |
| \`ext:ts\` | Yalnızca o uzantıda |
| \`lang:python\` | Yalnızca o dilde |
| \`case:yes\` | Büyük/küçük harfe duyarlı |

Arama varsayılan daldaki kodu tarar. Bütün repolarda ararken her kelime en az 3 harf olmalıdır.

### Satır geçmişi (Blame)

Bir dosyada **Blame** görünümü, her satırın en son hangi commit'le ve kim tarafından değiştirildiğini gösterir.
`,
      },
    ],
  },
  {
    title: "Otomasyon",
    sections: [
      {
        id: "ci",
        title: "CI: otomatik derleme ve test",
        summary: "Her push'ta komutlarınızı otomatik çalıştırma, secret'lar ve sonuçları izleme.",
        body: () => `
Repoya \`.tayyar/ci.yml\` dosyası eklerseniz her push'ta (ve ayarladığınız PR'larda) komutlarınız bir kapta çalışır. Sonuçlar repo → **CI** bölümünde ve PR'larda kontrol olarak görünür.

### Başlangıç dosyası

CI olmayan bir repoda **CI** bölümü aşağıdakine benzer hazır bir dosya önerir:

${FENCE}yaml
${ciSuggestedConfig("tr").trimEnd()}
${FENCE}

### Alanlar

| Alan | Anlamı |
|---|---|
| \`on\` | Ne zaman çalışacağı: \`push\`, \`pull_request\` ve dallar. Yazılmazsa her push'ta |
| \`jobs.<ad>\` | Bir iş. İşler paralel çalışır, en çok 10 |
| \`image\` | Kap imajı, sürümüyle (\`node:22\`, \`python:3.12\`). Yalnızca yöneticinin izin verdiği imajlar |
| \`steps\` | Sırayla çalışan komutlar; düz metin ya da \`name\` ve \`run\`. En çok 30 |
| \`timeout\` | Dakika; varsayılan 30, en çok 60 |
| \`env\` | Ortam değişkenleri |

### Secret'lar

Parola ve API anahtarlarını dosyaya yazmayın.

1. Repo **Ayarlar** → **CI secret'ları**.
2. **Ad** (ör. \`API_KEY\`) ve **Değer** girin.
3. Komutlarda \`$API_KEY\` olarak kullanın.

Değer loglarda \`***\` görünür ve arayüzde bir daha gösterilmez.

> **Dikkat:** CI dosyasını değiştirebilen herkes (Geliştirici ve üstü) değeri bir adımda okuyabilir; maskeleme bunu engellemez. Secret'ları yalnızca bu kişilerin görebileceği değerler için kullanın.

### Hazır değişkenler

\`CI\`, \`TAYYAR_SHA\`, \`TAYYAR_BRANCH\`, \`TAYYAR_REF\`, \`TAYYAR_REPOSITORY\`, \`TAYYAR_RUN_NUMBER\`, \`TAYYAR_EVENT\`, \`TAYYAR_PR_NUMBER\`.

### Çalıştırmaları yönetmek

- **Yeniden çalıştır** ve **İptal et** düğmeleri çalıştırma sayfasındadır.
- Çalıştırma başarısız olursa push eden kişiye (PR'da PR yazarına da) bildirim gider.

### GitHub Actions'tan farkı

\`uses:\`, \`needs:\`, \`strategy:\` ve \`runs-on:\` desteklenmez. Dosyada kullanılırsa CI bölümü ne yapılacağını söyler.
`,
      },
      {
        id: "pages",
        title: "Pages: statik site yayınlama",
        summary: "Repodaki siteyi şirket içinde bir adreste yayınlama.",
        body: () => `
Bir reponun HTML/CSS/JS dosyalarını şirket içinde bir web sitesi olarak yayınlayabilirsiniz. Ayar yeri: repo **Ayarlar** → **Pages**. Site adresi aynı kartta yazar.

### Kaynak: Dal

Seçilen dalın bir klasörü (\`/\`, \`/docs\`, \`/dist\` …) olduğu gibi yayınlanır ve her push'ta güncellenir. Derleme gerektirmeyen siteler için.

### Kaynak: CI build çıktısı

Siteyi CI derler. \`.tayyar/ci.yml\` içindeki işe \`pages\` ekleyin:

${FENCE}yaml
${PAGES_EXAMPLE}
${FENCE}

### Diğer ayarlar

- **Kimler görebilir:** **Repo erişimi olanlar** ya da **Şirket geneli**. Her durumda giriş gerekir.
- **Pull request önizlemeleri:** açıksa her PR'ın kendi önizleme adresi olur; PR sayfasındaki **Önizleme** kutusundan açılır.
- **Tek sayfa uygulaması (SPA):** React/Vue gibi uygulamalarda işaretleyin.
`,
      },
      {
        id: "yayin",
        title: "Sunucuya otomatik yayın",
        summary: "Bir dal değişince projeyi kendi sunucunuza (VPS) ya da hosting'inize otomatik gönderme.",
        body: () => `
İki yol var. Sunucuda komut çalıştırabiliyorsanız (SSH ile girilen bir VPS) birinci yol en kolayı ve en güvenlisidir.

### 1. Sunucu bağla (önerilen)

Sunucu, seçtiğiniz dalı dakikada bir kontrol eder ve değişince yeni sürümü kendisi çeker. Sunucunun şifresini ya da anahtarını Tayyar'a vermeniz gerekmez.

1. Repo **Ayarlar** → **Sunucular** → **Sunucu bağla**.
2. **Dal**'ı seçin (genellikle \`main\`), **Sunucudaki klasör**'ü yazın (ör. \`/var/www/site\`).
3. Güncellemeden sonra bir şey çalışacaksa **komut** alanına yazın (ör. \`npm ci && npm run build\`). Gerekmiyorsa boş bırakın.
4. Çıkan komutu kopyalayın, sunucuya SSH ile bağlanıp yapıştırın.
5. **✓ Sunucu bağlandı** yazısını görünce bitti.

Bundan sonra o dala giren her değişiklik (örneğin bir pull request merge edilince) yaklaşık bir dakika içinde sunucuya gelir.

### Sunucuda ne olur

- Klasör, dalın son haline getirilir. Repodan silinen dosyalar klasörden de silinir.
- Repoda **olmayan** dosyalara dokunulmaz: yüklenen görseller, \`.env\` gibi dosyalar yerinde kalır.
- Klasörde \`.git\` oluşmaz; repo verisi kullanıcının ev klasöründe, \`~/.tayyar-deploy\` altında durur.
- Komut varsa, her güncellemeden sonra o klasörün içinde çalışır.

> Komut **tek kullanımlıktır** ve **${DEPLOY_LINK_TTL_MINUTES} dakika** geçerlidir. Sunucuda \`git\` ve \`curl\` kurulu olmalı; yönetici (root) yetkisi gerekmez, ama kullanıcının klasöre yazma izni olmalı.

### Durumu izlemek ve kaldırmak

Repo **Ayarlar** → **Sunucular** her sunucu için son bağlantıyı ve son yayını gösterir: hangi commit, ne zaman, **Başarılı** ya da **Başarısız**.

- Sunucunun elindeki anahtar yalnızca bu repoyu **okuyabilir**; push yapamaz, başka repoyu göremez.
- **Bağlantıyı kaldır** anahtarı hemen geçersiz kılar. Sunucudaki dosyalar yerinde kalır.
- Sunucudan tamamen kaldırmak için kurulumun sonunda yazan iki adımı uygulayın: \`crontab -e\` ile ilgili satırı ve \`~/.tayyar-deploy\` altındaki klasörü silin.

### Sorun mu çıktı?

| Gördüğünüz | Ne yapmalı |
|---|---|
| "Kod geçersiz, kullanılmış ya da süresi dolmuş" | Sayfadan yeni bir komut oluşturun |
| "klasörüne yazma izni yok" | Klasörü oluşturup o kullanıcıya yazma izni verin (ör. \`sudo chown kullanici /var/www/site\`), sonra yeni komutla tekrar deneyin |
| "Zamanlama kurulamadı" | Sunucuda \`crontab\` yok ya da izinli değil. Ekranda yazan \`deploy.sh\` dosyasını dakikada bir çalışacak şekilde kendiniz zamanlayın |
| Son yayın **Başarısız**: komut hata verdi | Sunucuda \`~/.tayyar-deploy/<kimlik>/last.log\` dosyasına bakın; komutu düzeltmek için bağlantıyı kaldırıp yeniden bağlayın |
| **Bağlantı yok** | Sunucu ${DEPLOY_OFFLINE_MINUTES} dakikadır sormadı: sunucu kapalı olabilir ya da Tayyar'a ulaşamıyordur |

### 2. CI ile gönderme (FTP ya da SSH'li hosting)

Sunucuda komut çalıştıramıyorsanız (paylaşımlı hosting) gönderme işini CI yapar. Sunucu **internetten erişilebilir** olmalıdır; CI işleri şirket iç ağındaki adreslere bağlanamaz.

1. Bilgisayarınızda yalnızca bu iş için bir anahtar üretin: \`ssh-keygen -t ed25519 -f yayin_anahtari -N ""\`.
2. \`yayin_anahtari.pub\` dosyasının içeriğini sunucuda \`~/.ssh/authorized_keys\` dosyasına ekleyin.
3. Repo **Ayarlar** → **CI secret'ları**: \`DEPLOY_KEY\` adıyla \`yayin_anahtari\` dosyasının **tamamını** (bütün satırlarıyla) kaydedin.
4. \`.tayyar/ci.yml\` dosyasına şu işi ekleyin (adresi ve klasörü kendinize göre değiştirin):

${FENCE}yaml
on:
  push:
    branches: [main]
jobs:
  yayin:
    image: node:22
    steps:
      - npm ci
      - npm run build
      - name: Sunucuya gönder
        run: |
          mkdir -p ~/.ssh && printf '%s\\n' "$DEPLOY_KEY" > ~/.ssh/id && chmod 600 ~/.ssh/id
          scp -i ~/.ssh/id -o StrictHostKeyChecking=accept-new -r dist/* kullanici@sunucu.example.com:/var/www/site/
${FENCE}

> **Dikkat:** CI dosyasını değiştirebilen herkes (Geliştirici ve üstü) bu anahtarı kullanabilir. Anahtara sunucuda yalnızca gereken yetkiyi verin ve \`main\` dalını [koruyun](#koruma).
`,
      },
    ],
  },
  {
    title: "Güvenlik",
    sections: [
      {
        id: "secret",
        title: "Push reddedildi: gizli bilgi",
        summary: "Push'unuz parola ya da anahtar içerdiği için reddedildiyse ne yapmalı.",
        body: () => `
Tayyar, push edilen değişikliklerde parola, token ve özel anahtar arar. Bulursa push'u reddeder. Değerin kendisi gösterilmez; yalnızca dosya, satır ve ilk karakterler:

${FENCE}text
Tayyar: push reddedildi: gizli bilgi (secret) içeriyor olabilir. …
${FENCE}

### Ne yapmalı

1. Değeri koddan çıkarın; ortam değişkeni ya da [CI secret'ları](#ci) kullanın.
2. Commit'i düzeltin: son commit ise \`git commit --amend\`, daha eskiyse \`git rebase -i\`.
3. Yeniden push edin.

> Değer gerçekse sağlayıcısında iptal edip yenisini oluşturun. Push edilmemiş olsa da bilgisayarınızda ve geçmişte duruyor.

### Yanlış alarm

Gerçekten yanlış alarmsa (ör. test verisi) o satırın sonuna \`tayyar:allow-secret\` yorumunu ekleyin.

Tarayıcıdan yapılan kayıtlar da aynı denetimden geçer.
`,
      },
      {
        id: "uyarilar",
        title: "Güvenlik: bağımlılık uyarıları",
        summary: "Kullandığınız paketlerde bilinen güvenlik açığı çıktığında.",
        body: () => `
Repodaki \`package-lock.json\`, \`pnpm-lock.yaml\`, \`yarn.lock\`, \`requirements.txt\` ve \`poetry.lock\` dosyaları bilinen güvenlik açıklarıyla karşılaştırılır.

Açıklı bir paket sürümü varsa repo → **Güvenlik** bölümünde uyarı çıkar: önem (**Kritik**, **Yüksek**, **Orta**, **Düşük**), mevcut sürüm ve düzelten sürüm.

### Ne yapmalı

- Paketi düzelten sürüme yükseltip push edin; uyarı kendiliğinden **Düzeldi** olur.
- Uygulanamıyorsa bakımcılar uyarıyı gerekçeyle kapatabilir: **Kullanılmıyor**, **Risk kabul edildi**, **Yanlış alarm**, **Düzeltme yok**.

Yüksek ve kritik yeni uyarılarda repo bakımcılarına bildirim gider.
`,
      },
      {
        id: "hatalar",
        title: "Sık karşılaşılan mesajlar",
        summary: "Hata mesajlarının anlamı ve çözümü.",
        body: () => `
### Git ve push

| Mesaj | Ne demek, ne yapmalı |
|---|---|
| Git parola soruyor, parolam kabul edilmiyor | Hesap parolası Git'te çalışmaz; [bilgisayarınızı bağlayın](#baglan) |
| "Kod geçersiz, kullanılmış ya da süresi dolmuş" | Bağlama komutu tek kullanımlıktır; [yeni komut alın](#baglan) |
| \`Tayyar: … protected branch, changes must go through a pull request.\` | Dal korumalı; değişikliği bir dala push edip [pull request](#pr) açın |
| \`Tayyar: … force push is not allowed.\` | Korumalı dalda geçmiş yeniden yazılamaz; yeni bir commit ile düzeltin |
| \`Tayyar: … pushing needs the … role.\` | Bu dala push için rolünüz yetmiyor; repo bakımcısına başvurun |
| \`Tayyar: push reddedildi: gizli bilgi …\` | Bkz. [Push reddedildi: gizli bilgi](#secret) |

### Giriş ve bağlantılar

| Mesaj | Ne demek, ne yapmalı |
|---|---|
| "Çok fazla deneme. N saniye sonra tekrar deneyin." | Birkaç yanlış girişten sonra kısa bir bekleme; süre dolunca tekrar deneyin |
| "Bağlantı geçersiz, kullanılmış veya süresi dolmuş." | Parola bağlantısı 24 saat (sıfırlama bağlantısı 30 dakika) geçerlidir; yenisini isteyin |

### CI ve sunucu

| Mesaj | Ne demek, ne yapmalı |
|---|---|
| CI: "… işinin imajı (…) izinli değil" | Yalnızca izinli imajlar çalışır; yöneticinizden imajı izin listesine eklemesini isteyin |
| "Depolama alanı dolmak üzere…" | Sunucunun diski dolmak üzere; yöneticinize haber verin |

Burada olmayan bir sorunda sistem yöneticinize başvurun.
`,
      },
    ],
  },
];

export const guide: HelpGuide = { quickStart: QUICK_START, groups: GROUPS };

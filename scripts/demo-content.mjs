// Content of the demo data (scripts/seed-demo.mjs), one set per language
// (ADR-084). Made up; never real company data. People are referred to by role:
//   pm        project manager, creates the projects
//   dev       developer, opens the pull requests
//   maint     maintainer, reviews and merges
//   reporter  reports issues
//   suspended a suspended account
//   invited   invited, never signed in

const fence = '```';

/** @type {Record<'tr' | 'en', any>} */
export const DEMO_CONTENT = {
  tr: {
    people: {
      pm: { username: 'ayse', displayName: 'Ayşe Yılmaz', systemRole: 'PROJECT_MANAGER' },
      dev: { username: 'mehmet', displayName: 'Mehmet Kaya', systemRole: 'USER' },
      maint: { username: 'elif', displayName: 'Elif Demir', systemRole: 'USER' },
      reporter: { username: 'can', displayName: 'Can Öztürk', systemRole: 'USER' },
      suspended: { username: 'burak', displayName: 'Burak Şahin', systemRole: 'USER' },
      invited: { username: 'zeynep', displayName: 'Zeynep Arslan', systemRole: 'USER' },
    },
    tokenName: 'demo-verisi',
    projects: {
      portal: {
        slug: 'musteri-portali',
        name: 'Müşteri Portalı',
        description: 'Müşterilerin randevu ve sonuçlarını gördüğü web portalı (demo verisi).',
        repos: { web: { slug: 'web', description: 'Portalın web ön yüzü' }, api: { slug: 'api', description: 'Portalın sunucu tarafı' } },
      },
      booking: {
        slug: 'randevu',
        name: 'Randevu Sistemi',
        description: 'Şube randevu planlama uygulaması (demo verisi).',
        repos: { server: { slug: 'sunucu', description: 'Randevu servisi' } },
      },
      infra: {
        slug: 'altyapi',
        name: 'Altyapı',
        description: 'Sunucu kurulum betikleri ve işletim belgeleri (demo verisi).',
        repos: { docs: { slug: 'belgeler', description: 'Kurulum ve işletim belgeleri', initReadme: true } },
      },
    },
    personalRepo: { slug: 'notlar', description: 'Kişisel notlar ve denemeler' },
    web: {
      init: ['Proje iskeleti', {
        'README.md': `# Müşteri Portalı: web\n\nMüşterilerin randevularını ve sonuçlarını gördüğü web ön yüzü.\n\n> Bu depo **demo verisidir**; gerçek bir projeye ait değildir.\n\n## Geliştirme\n\n${fence}bash\npnpm install\npnpm dev\n${fence}\n\n## Klasörler\n\n| Klasör | İçerik |\n|---|---|\n| \`src/\` | Uygulama kodu |\n| \`docs/\` | Belgeler |\n`,
        'package.json': `${JSON.stringify({ name: 'musteri-portali-web', version: '0.1.0', private: true, scripts: { dev: 'vite', build: 'vite build', test: 'vitest' } }, null, 2)}\n`,
        'src/main.ts': `import { createApp } from "./app";\n\ncreateApp({ title: "Müşteri Portalı" }).mount("#app");\n`,
        'src/app.ts': `export interface AppOptions {\n  title: string;\n}\n\nexport function createApp(options: AppOptions) {\n  return {\n    mount(selector: string) {\n      const el = document.querySelector(selector);\n      if (el) el.textContent = options.title;\n    },\n  };\n}\n`,
        '.gitignore': 'node_modules/\ndist/\n',
      }],
      list: ['Randevu listesi sayfası', {
        'src/pages/randevular.ts': `export interface Randevu {\n  id: string;\n  tarih: string;\n  sube: string;\n}\n\nexport function randevuSatiri(r: Randevu): string {\n  return \`\${r.tarih} · \${r.sube}\`;\n}\n`,
      }],
      dates: ['Tarih biçimi Türkçe', {
        'src/format.ts': `const fmt = new Intl.DateTimeFormat("tr-TR", { dateStyle: "long", timeStyle: "short" });\n\nexport const tarih = (iso: string) => fmt.format(new Date(iso));\n`,
      }],
      setupDoc: ['Kurulum belgesi', { 'docs/kurulum.md': `# Kurulum\n\n1. Depoyu klonlayın.\n2. \`pnpm install\` çalıştırın.\n3. \`pnpm dev\` ile başlatın.\n` }],
      loginBranch: 'ozellik/giris-ekrani',
      loginForm: ['Giriş formu', {
        'src/pages/giris.ts': `export async function girisYap(kullanici: string, parola: string): Promise<boolean> {\n  const res = await fetch("/api/oturum", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ kullanici, parola }),\n  });\n  return res.ok;\n}\n`,
      }],
      loginError: ['Hatalı girişte mesaj göster', {
        'src/pages/giris.ts': `export async function girisYap(kullanici: string, parola: string): Promise<{ ok: boolean; mesaj?: string }> {\n  const res = await fetch("/api/oturum", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ kullanici, parola }),\n  });\n  return res.ok ? { ok: true } : { ok: false, mesaj: "Kullanıcı adı veya parola hatalı." };\n}\n`,
      }],
      themeBranch: 'ozellik/koyu-tema',
      theme: ['Koyu tema renkleri', {
        'src/theme.css': `:root {\n  --zemin: #ffffff;\n  --yazi: #0b2547;\n}\n\n@media (prefers-color-scheme: dark) {\n  :root {\n    --zemin: #071a33;\n    --yazi: #e6edf6;\n  }\n}\n`,
      }],
    },
    api: {
      init: ['Servis iskeleti', {
        'README.md': `# Müşteri Portalı: API\n\nPortalın sunucu tarafı. **Demo verisi.**\n`,
        'src/server.ts': `import { createServer } from "node:http";\n\ncreateServer((req, res) => {\n  res.setHeader("Content-Type", "application/json");\n  res.end(JSON.stringify({ durum: "çalışıyor" }));\n}).listen(8080);\n`,
      }],
      health: ['Sağlık kontrolü uç noktası', {
        'src/health.ts': `export function saglik() {\n  return { durum: "çalışıyor", zaman: new Date().toISOString() };\n}\n`,
      }],
      branch: 'ozellik/randevu-ucu',
      draft: ['Randevu listesi uç noktası (taslak)', {
        'src/randevular.ts': `export interface Randevu {\n  id: string;\n  tarih: string;\n}\n\nexport function randevular(): Randevu[] {\n  return [];\n}\n`,
      }],
    },
    server: {
      init: ['İlk sürüm', {
        'README.md': `# Randevu servisi\n\nŞubelerin randevu takvimini yönetir. **Demo verisi.**\n`,
        'src/takvim.ts': `export function bosSaatler(dolu: string[], tum: string[]): string[] {\n  return tum.filter((s) => !dolu.includes(s));\n}\n`,
      }],
      tests: ['Takvim testleri', {
        'src/takvim.test.ts': `import { bosSaatler } from "./takvim.ts";\n\nif (bosSaatler(["09:00"], ["09:00", "10:00"]).join() !== "10:00") throw new Error("boş saatler yanlış");\nconsole.log("\\x1b[32m✓ takvim testleri geçti\\x1b[0m");\n`,
      }],
      ci: ["CI: takvim testleri her push'ta", {
        '.tayyar/ci.yml': `on: [push, pull_request]\n\njobs:\n  test:\n    image: node:22-alpine\n    timeout: 10\n    steps:\n      - name: Takvim testleri\n        run: node --experimental-strip-types src/takvim.test.ts\n`,
      }],
    },
    labels: { bug: 'hata', enhancement: 'iyileştirme', question: 'soru', documentation: 'belgeler' },
    extraLabel: { name: 'erişilebilirlik', color: '#5319e7', description: 'Ekran okuyucu, kontrast, klavye' },
    issues: {
      loginBug: ['Hatalı parolada mesaj görünmüyor', '## Adımlar\n\n1. Giriş ekranını açın\n2. Yanlış parola girin\n3. **Giriş** düğmesine basın\n\n**Beklenen:** "Kullanıcı adı veya parola hatalı" mesajı\n**Olan:** Sayfa hiçbir şey söylemiyor'],
      contrast: ['Koyu temada açıklama yazıları okunmuyor', 'Koyu temada gri yazılar arka planla karışıyor. Kontrast oranı 3:1 civarında.'],
      dates: ['Tarihler gün.ay.yıl biçiminde gösterilsin', 'Randevu listesinde tarihler `2026-03-14` gibi görünüyor; `14.03.2026` olmalı.'],
      datesDone: 'Sürüm 1.0.0 ile geldi, kapatıyorum.',
      ie: ['Internet Explorer 11 desteği', 'Bazı şubelerde eski bilgisayarlar var; portal açılmıyor.'],
      ieAnswer: 'IE 11 artık desteklenmiyor; şubelere güncel tarayıcı kurulumu planlandı.',
      https: ['Kurulum belgesine HTTPS sertifikası adımı eklensin', 'Yeni geliştiriciler yerel sertifikayı nasıl kuracaklarını bilmiyor.'],
      contrastComment: 'Ekran görüntüsü için ekip kanalına bakabilirsiniz; özellikle tarih satırları zor okunuyor.',
    },
    pulls: {
      login: { title: 'Giriş ekranı', body: (issue) => `Kullanıcı adı ve parolayla giriş formunu ekler.\n\n- [x] Form\n- [x] Hatalı girişte mesaj\n- [ ] Parolamı unuttum bağlantısı (ayrı PR)\n\nFixes #${issue}` },
      loginApproval: 'Güzel olmuş, hata mesajı da anlaşılır. 👍',
      theme: { title: 'Koyu tema desteği', body: (issue) => `İşletim sistemi koyu temadaysa portal da koyu açılır.\n\nCloses #${issue}` },
      themeChanges: 'Kontrast yeterli değil gibi; `--yazi` rengini biraz açalım mı?',
      themeReply: 'Haklısın, bakıyorum. Erişilebilirlik kontrolünden de geçireceğim.',
      draft: { title: 'Randevu listesi uç noktası', body: 'Henüz taslak: veritabanı bağlantısı sonraki adımda.' },
    },
    releases: {
      web: { title: 'Sürüm 1.0.0', notes: '## Yenilikler\n\n- Randevu listesi\n- Giriş ekranı\n- Türkçe tarih biçimi' },
      server: { title: 'İlk deneme sürümü', notes: 'Takvimde boş saatleri bulur.' },
    },
    suspendReason: 'Demo: ayrılan çalışan',
  },

  en: {
    people: {
      pm: { username: 'alice', displayName: 'Alice Morgan', systemRole: 'PROJECT_MANAGER' },
      dev: { username: 'ben', displayName: 'Ben Carter', systemRole: 'USER' },
      maint: { username: 'chloe', displayName: 'Chloe Evans', systemRole: 'USER' },
      reporter: { username: 'dan', displayName: 'Dan Brooks', systemRole: 'USER' },
      suspended: { username: 'eric', displayName: 'Eric Hayes', systemRole: 'USER' },
      invited: { username: 'fiona', displayName: 'Fiona Reid', systemRole: 'USER' },
    },
    tokenName: 'demo-data',
    projects: {
      portal: {
        slug: 'customer-portal',
        name: 'Customer Portal',
        description: 'Web portal where customers see their appointments and results (demo data).',
        repos: { web: { slug: 'web', description: 'Web front end of the portal' }, api: { slug: 'api', description: 'Server side of the portal' } },
      },
      booking: {
        slug: 'booking',
        name: 'Booking System',
        description: 'Appointment planning for the branches (demo data).',
        repos: { server: { slug: 'server', description: 'Booking service' } },
      },
      infra: {
        slug: 'infrastructure',
        name: 'Infrastructure',
        description: 'Server setup scripts and operations docs (demo data).',
        repos: { docs: { slug: 'docs', description: 'Setup and operations docs', initReadme: true } },
      },
    },
    personalRepo: { slug: 'notes', description: 'Personal notes and experiments' },
    web: {
      init: ['Project skeleton', {
        'README.md': `# Customer Portal: web\n\nThe web front end where customers see their appointments and results.\n\n> This repository is **demo data**; it does not belong to a real project.\n\n## Development\n\n${fence}bash\npnpm install\npnpm dev\n${fence}\n\n## Folders\n\n| Folder | Contents |\n|---|---|\n| \`src/\` | Application code |\n| \`docs/\` | Documentation |\n`,
        'package.json': `${JSON.stringify({ name: 'customer-portal-web', version: '0.1.0', private: true, scripts: { dev: 'vite', build: 'vite build', test: 'vitest' } }, null, 2)}\n`,
        'src/main.ts': `import { createApp } from "./app";\n\ncreateApp({ title: "Customer Portal" }).mount("#app");\n`,
        'src/app.ts': `export interface AppOptions {\n  title: string;\n}\n\nexport function createApp(options: AppOptions) {\n  return {\n    mount(selector: string) {\n      const el = document.querySelector(selector);\n      if (el) el.textContent = options.title;\n    },\n  };\n}\n`,
        '.gitignore': 'node_modules/\ndist/\n',
      }],
      list: ['Appointment list page', {
        'src/pages/appointments.ts': `export interface Appointment {\n  id: string;\n  date: string;\n  branch: string;\n}\n\nexport function appointmentRow(a: Appointment): string {\n  return \`\${a.date} · \${a.branch}\`;\n}\n`,
      }],
      dates: ['Format dates for the reader', {
        'src/format.ts': `const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" });\n\nexport const formatDate = (iso: string) => fmt.format(new Date(iso));\n`,
      }],
      setupDoc: ['Setup guide', { 'docs/setup.md': `# Setup\n\n1. Clone the repository.\n2. Run \`pnpm install\`.\n3. Start it with \`pnpm dev\`.\n` }],
      loginBranch: 'feature/login-screen',
      loginForm: ['Login form', {
        'src/pages/login.ts': `export async function signIn(username: string, password: string): Promise<boolean> {\n  const res = await fetch("/api/session", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ username, password }),\n  });\n  return res.ok;\n}\n`,
      }],
      loginError: ['Show a message on a failed sign-in', {
        'src/pages/login.ts': `export async function signIn(username: string, password: string): Promise<{ ok: boolean; message?: string }> {\n  const res = await fetch("/api/session", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ username, password }),\n  });\n  return res.ok ? { ok: true } : { ok: false, message: "Incorrect username or password." };\n}\n`,
      }],
      themeBranch: 'feature/dark-theme',
      theme: ['Dark theme colours', {
        'src/theme.css': `:root {\n  --background: #ffffff;\n  --text: #0b2547;\n}\n\n@media (prefers-color-scheme: dark) {\n  :root {\n    --background: #071a33;\n    --text: #e6edf6;\n  }\n}\n`,
      }],
    },
    api: {
      init: ['Service skeleton', {
        'README.md': `# Customer Portal: API\n\nServer side of the portal. **Demo data.**\n`,
        'src/server.ts': `import { createServer } from "node:http";\n\ncreateServer((req, res) => {\n  res.setHeader("Content-Type", "application/json");\n  res.end(JSON.stringify({ status: "up" }));\n}).listen(8080);\n`,
      }],
      health: ['Health check endpoint', {
        'src/health.ts': `export function health() {\n  return { status: "up", time: new Date().toISOString() };\n}\n`,
      }],
      branch: 'feature/appointments-endpoint',
      draft: ['Appointment list endpoint (draft)', {
        'src/appointments.ts': `export interface Appointment {\n  id: string;\n  date: string;\n}\n\nexport function appointments(): Appointment[] {\n  return [];\n}\n`,
      }],
    },
    server: {
      init: ['First version', {
        'README.md': `# Booking service\n\nManages the appointment calendar of the branches. **Demo data.**\n`,
        'src/calendar.ts': `export function freeSlots(taken: string[], all: string[]): string[] {\n  return all.filter((s) => !taken.includes(s));\n}\n`,
      }],
      tests: ['Calendar tests', {
        'src/calendar.test.ts': `import { freeSlots } from "./calendar.ts";\n\nif (freeSlots(["09:00"], ["09:00", "10:00"]).join() !== "10:00") throw new Error("free slots are wrong");\nconsole.log("\\x1b[32m✓ calendar tests passed\\x1b[0m");\n`,
      }],
      ci: ['CI: calendar tests on every push', {
        '.tayyar/ci.yml': `on: [push, pull_request]\n\njobs:\n  test:\n    image: node:22-alpine\n    timeout: 10\n    steps:\n      - name: Calendar tests\n        run: node --experimental-strip-types src/calendar.test.ts\n`,
      }],
    },
    labels: { bug: 'bug', enhancement: 'enhancement', question: 'question', documentation: 'documentation' },
    extraLabel: { name: 'accessibility', color: '#5319e7', description: 'Screen readers, contrast, keyboard' },
    issues: {
      loginBug: ['No message on a wrong password', '## Steps\n\n1. Open the sign-in page\n2. Enter a wrong password\n3. Press **Sign in**\n\n**Expected:** the message "Incorrect username or password"\n**Actual:** the page says nothing'],
      contrast: ['Descriptions are hard to read in the dark theme', 'In the dark theme the grey text blends into the background. The contrast ratio is about 3:1.'],
      dates: ['Show dates in the reader\'s format', 'Dates in the appointment list look like `2026-03-14`; they should follow the reader\'s locale.'],
      datesDone: 'Shipped in version 1.0.0, closing.',
      ie: ['Internet Explorer 11 support', 'Some branches still have old computers; the portal does not open there.'],
      ieAnswer: 'IE 11 is no longer supported; the branches are getting a current browser.',
      https: ['Add an HTTPS certificate step to the setup guide', 'New developers do not know how to set up the local certificate.'],
      contrastComment: 'There is a screenshot in the team channel; the date rows are the hardest to read.',
    },
    pulls: {
      login: { title: 'Login screen', body: (issue) => `Adds the username and password sign-in form.\n\n- [x] Form\n- [x] Message on a failed sign-in\n- [ ] Forgot password link (separate PR)\n\nFixes #${issue}` },
      loginApproval: 'Looks good, and the error message is clear. 👍',
      theme: { title: 'Dark theme support', body: (issue) => `The portal opens dark when the operating system uses a dark theme.\n\nCloses #${issue}` },
      themeChanges: 'The contrast still looks too low; shall we make `--text` a bit lighter?',
      themeReply: 'Good point, on it. I will run it through an accessibility check too.',
      draft: { title: 'Appointment list endpoint', body: 'Still a draft: the database connection comes next.' },
    },
    releases: {
      web: { title: 'Version 1.0.0', notes: '## What\'s new\n\n- Appointment list\n- Login screen\n- Dates in the reader\'s format' },
      server: { title: 'First preview', notes: 'Finds the free slots in the calendar.' },
    },
    suspendReason: 'Demo: left the company',
  },
};

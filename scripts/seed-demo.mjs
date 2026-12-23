#!/usr/bin/env node
// Demo data for a development installation (ADR-054): made-up users,
// projects, repositories with real git history, issues with labels, pull
// requests (one closing an issue), reviews, releases and a CI configuration (randevu/sunucu), created through the public API and git over HTTPS, the way a
// user would. Never real company data; never on production.
//
//   DEMO_ADMIN_LOGIN=… DEMO_ADMIN_PASSWORD=… pnpm db:seed:demo
//
// Needs the dev stack (web :3000, API :3001) and an ACTIVE ADMIN login. In
// development the admin may not have MFA set up: MFA_ENFORCE=false (ADR-052).
// The demo users get random passwords that are not printed; an admin can send
// them a reset link. No shell: git runs with an argument array.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const BASE = (process.env.DEMO_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const adminLogin = process.env.DEMO_ADMIN_LOGIN;
const adminPassword = process.env.DEMO_ADMIN_PASSWORD;
if (!adminLogin || !adminPassword) fail('DEMO_ADMIN_LOGIN ve DEMO_ADMIN_PASSWORD gerekli.');
if (process.env.NODE_ENV === 'production') fail('Demo verisi üretimde oluşturulmaz.');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) fail(`Yalnızca yerel kurulum: ${BASE}`);

function fail(message) {
  console.error(`seed-demo: ${message}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch that waits out the API's rate limits (429 + Retry-After). */
async function fetchPatiently(url, init) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init);
    if (res.status !== 429 || attempt === 8) return res;
    const wait = Number(res.headers.get('retry-after') ?? 15);
    console.log(`  hız sınırı, ${wait} sn bekleniyor…`);
    await sleep(wait * 1000);
  }
}

/** A logged-in API client. */
async function session(login, password) {
  const headers = { Origin: BASE, 'Content-Type': 'application/json' };
  const res = await fetchPatiently(`${BASE}/api/v1/auth/login`, { method: 'POST', headers, body: JSON.stringify({ login, password }) });
  if (!res.ok) fail(`${login} giriş yapamadı (${res.status}).`);
  const body = await res.json();
  if (body.status !== 'ACTIVE') fail(`${login} oturumu ${body.status}; geliştirmede MFA_ENFORCE=false ile çalıştırın (ADR-052).`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const info = await (await fetch(`${BASE}/api/v1/auth/session`, { headers: { Cookie: cookie } })).json();
  const auth = { ...headers, Cookie: cookie, 'X-CSRF-Token': info.csrfToken };
  const call = async (method, path, body, { ok = [] } = {}) => {
    const r = await fetchPatiently(`${BASE}/api/v1${path}`, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok && !ok.includes(r.status)) fail(`${login}: ${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  return { login, call, get: (p) => call('GET', p).then((r) => r.body), post: (p, b, o) => call('POST', p, b, o).then((r) => r.body) };
}

const admin = await session(adminLogin, adminPassword);
const exists = await admin.call('GET', '/projects/musteri-portali', undefined, { ok: [404] });
if (exists.status === 200) {
  console.log('seed-demo: demo verisi zaten var (musteri-portali); bir şey yapılmadı.');
  process.exit(0);
}

// --- users --------------------------------------------------------------
const PEOPLE = [
  { username: 'ayse', displayName: 'Ayşe Yılmaz', systemRole: 'PROJECT_MANAGER' },
  { username: 'mehmet', displayName: 'Mehmet Kaya', systemRole: 'USER' },
  { username: 'elif', displayName: 'Elif Demir', systemRole: 'USER' },
  { username: 'can', displayName: 'Can Öztürk', systemRole: 'USER' },
  { username: 'burak', displayName: 'Burak Şahin', systemRole: 'USER', suspend: true },
  { username: 'zeynep', displayName: 'Zeynep Arslan', systemRole: 'USER', invitedOnly: true },
];
const users = {};
for (const p of PEOPLE) {
  const created = await admin.call(
    'POST',
    '/admin/users',
    { username: p.username, email: `${p.username}@example.test`, displayName: p.displayName, systemRole: p.systemRole, delivery: 'link' },
    { ok: [409] },
  );
  if (created.status === 409) fail(`${p.username} kullanıcısı zaten var; demo verisi boş bir veritabanı ister.`);
  const { user, link } = created.body;
  if (!p.invitedOnly) {
    const password = randomBytes(18).toString('base64url');
    const token = new URL(link.url).hash.replace(/^#token=/, '');
    const r = await fetchPatiently(`${BASE}/api/v1/auth/password/reset`, { method: 'POST', headers: { Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, newPassword: password }) });
    if (!r.ok) fail(`${p.username} parolası belirlenemedi (${r.status}).`);
    users[p.username] = { ...user, password };
  }
  console.log(`kullanıcı ${p.username}`);
}

const as = {};
for (const name of ['ayse', 'mehmet', 'elif', 'can']) as[name] = await session(name, users[name].password);
const tokens = {};
for (const name of Object.keys(as)) {
  tokens[name] = (await as[name].post('/auth/tokens', { name: 'demo-verisi', scopes: ['repository:read', 'repository:write'], expiresInDays: 1 })).token;
}

// --- projects and repositories -------------------------------------------
const PROJECTS = [
  {
    slug: 'musteri-portali',
    name: 'Müşteri Portalı',
    description: 'Müşterilerin randevu ve sonuçlarını gördüğü web portalı (demo verisi).',
    members: [['elif', 'MAINTAINER'], ['mehmet', 'DEVELOPER'], ['can', 'REPORTER']],
    repos: [
      { slug: 'web', description: 'Portalın web ön yüzü' },
      { slug: 'api', description: 'Portalın sunucu tarafı' },
    ],
  },
  {
    slug: 'randevu',
    name: 'Randevu Sistemi',
    description: 'Şube randevu planlama uygulaması (demo verisi).',
    members: [['can', 'MAINTAINER'], ['elif', 'DEVELOPER']],
    repos: [{ slug: 'sunucu', description: 'Randevu servisi' }],
  },
  {
    slug: 'altyapi',
    name: 'Altyapı',
    description: 'Sunucu kurulum betikleri ve işletim belgeleri (demo verisi).',
    members: [['mehmet', 'MAINTAINER']],
    repos: [{ slug: 'belgeler', description: 'Kurulum ve işletim belgeleri', initReadme: true }],
  },
];
for (const p of PROJECTS) {
  await as.ayse.post('/projects', { slug: p.slug, name: p.name, description: p.description });
  for (const [username, role] of p.members) await as.ayse.post(`/projects/${p.slug}/members`, { username, role });
  for (const r of p.repos) await as.ayse.post(`/repos/${p.slug}`, r);
  console.log(`proje ${p.slug}`);
}
await as.mehmet.post('/repos/mehmet', { slug: 'notlar', description: 'Kişisel notlar ve denemeler', initReadme: true });

// --- git history ----------------------------------------------------------
const work = mkdtempSync(join(tmpdir(), 'tayyar-demo-'));
const PEOPLE_GIT = { ayse: 'Ayşe Yılmaz', mehmet: 'Mehmet Kaya', elif: 'Elif Demir', can: 'Can Öztürk' };
let clock = Date.now() - 21 * 86_400_000;

function repoDir(name) {
  const dir = join(work, name);
  mkdirSync(dir);
  git(dir, 'ayse', ['init', '-q', '-b', 'main']);
  return dir;
}
function git(dir, who, args) {
  const date = new Date(clock).toISOString();
  const env = {
    PATH: process.env.PATH,
    HOME: work,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_AUTHOR_NAME: PEOPLE_GIT[who],
    GIT_AUTHOR_EMAIL: `${who}@example.test`,
    GIT_COMMITTER_NAME: PEOPLE_GIT[who],
    GIT_COMMITTER_EMAIL: `${who}@example.test`,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const r = spawnSync('git', ['-c', 'credential.helper=', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, env, encoding: 'utf8' });
  if (r.status !== 0) fail(`git ${args[0]}: ${r.stderr.slice(-400)}`);
  return r.stdout.trim();
}
function commit(dir, who, message, files, hours = 5) {
  clock += hours * 3_600_000;
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, who, ['add', '-A']);
  git(dir, who, ['commit', '-q', '-m', message]);
}
function push(dir, who, ns, repo, branch) {
  const url = new URL(`${BASE}/${ns}/${repo}.git`);
  url.username = who;
  url.password = tokens[who];
  git(dir, who, ['push', '-q', url.toString(), `${branch}:${branch}`]);
}

// musteri-portali/web
const web = repoDir('web');
commit(web, 'ayse', 'Proje iskeleti', {
  'README.md': `# Müşteri Portalı: web\n\nMüşterilerin randevularını ve sonuçlarını gördüğü web ön yüzü.\n\n> Bu depo **demo verisidir**; gerçek bir projeye ait değildir.\n\n## Geliştirme\n\n\`\`\`bash\npnpm install\npnpm dev\n\`\`\`\n\n## Klasörler\n\n| Klasör | İçerik |\n|---|---|\n| \`src/\` | Uygulama kodu |\n| \`docs/\` | Belgeler |\n`,
  'package.json': `${JSON.stringify({ name: 'musteri-portali-web', version: '0.1.0', private: true, scripts: { dev: 'vite', build: 'vite build', test: 'vitest' } }, null, 2)}\n`,
  'src/main.ts': `import { createApp } from "./app";\n\ncreateApp({ title: "Müşteri Portalı" }).mount("#app");\n`,
  'src/app.ts': `export interface AppOptions {\n  title: string;\n}\n\nexport function createApp(options: AppOptions) {\n  return {\n    mount(selector: string) {\n      const el = document.querySelector(selector);\n      if (el) el.textContent = options.title;\n    },\n  };\n}\n`,
  '.gitignore': 'node_modules/\ndist/\n',
});
commit(web, 'mehmet', 'Randevu listesi sayfası', {
  'src/pages/randevular.ts': `export interface Randevu {\n  id: string;\n  tarih: string;\n  sube: string;\n}\n\nexport function randevuSatiri(r: Randevu): string {\n  return \`\${r.tarih} · \${r.sube}\`;\n}\n`,
});
commit(web, 'elif', 'Tarih biçimi Türkçe', {
  'src/format.ts': `const fmt = new Intl.DateTimeFormat("tr-TR", { dateStyle: "long", timeStyle: "short" });\n\nexport const tarih = (iso: string) => fmt.format(new Date(iso));\n`,
});
commit(web, 'mehmet', 'Kurulum belgesi', { 'docs/kurulum.md': `# Kurulum\n\n1. Depoyu klonlayın.\n2. \`pnpm install\` çalıştırın.\n3. \`pnpm dev\` ile başlatın.\n` });
push(web, 'ayse', 'musteri-portali', 'web', 'main');
git(web, 'mehmet', ['checkout', '-q', '-b', 'ozellik/giris-ekrani']);
commit(web, 'mehmet', 'Giriş formu', {
  'src/pages/giris.ts': `export async function girisYap(kullanici: string, parola: string): Promise<boolean> {\n  const res = await fetch("/api/oturum", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ kullanici, parola }),\n  });\n  return res.ok;\n}\n`,
});
commit(web, 'mehmet', 'Hatalı girişte mesaj göster', {
  'src/pages/giris.ts': `export async function girisYap(kullanici: string, parola: string): Promise<{ ok: boolean; mesaj?: string }> {\n  const res = await fetch("/api/oturum", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ kullanici, parola }),\n  });\n  return res.ok ? { ok: true } : { ok: false, mesaj: "Kullanıcı adı veya parola hatalı." };\n}\n`,
}, 2);
push(web, 'mehmet', 'musteri-portali', 'web', 'ozellik/giris-ekrani');
git(web, 'mehmet', ['checkout', '-q', 'main']);
git(web, 'mehmet', ['checkout', '-q', '-b', 'ozellik/koyu-tema']);
commit(web, 'mehmet', 'Koyu tema renkleri', {
  'src/theme.css': `:root {\n  --zemin: #ffffff;\n  --yazi: #0b2547;\n}\n\n@media (prefers-color-scheme: dark) {\n  :root {\n    --zemin: #071a33;\n    --yazi: #e6edf6;\n  }\n}\n`,
});
push(web, 'mehmet', 'musteri-portali', 'web', 'ozellik/koyu-tema');

// musteri-portali/api
const api = repoDir('api');
commit(api, 'elif', 'Servis iskeleti', {
  'README.md': `# Müşteri Portalı: API\n\nPortalın sunucu tarafı. **Demo verisi.**\n`,
  'src/server.ts': `import { createServer } from "node:http";\n\ncreateServer((req, res) => {\n  res.setHeader("Content-Type", "application/json");\n  res.end(JSON.stringify({ durum: "çalışıyor" }));\n}).listen(8080);\n`,
});
commit(api, 'elif', 'Sağlık kontrolü uç noktası', {
  'src/health.ts': `export function saglik() {\n  return { durum: "çalışıyor", zaman: new Date().toISOString() };\n}\n`,
});
push(api, 'elif', 'musteri-portali', 'api', 'main');
git(api, 'elif', ['checkout', '-q', '-b', 'ozellik/randevu-ucu']);
commit(api, 'elif', 'Randevu listesi uç noktası (taslak)', {
  'src/randevular.ts': `export interface Randevu {\n  id: string;\n  tarih: string;\n}\n\nexport function randevular(): Randevu[] {\n  return [];\n}\n`,
});
push(api, 'elif', 'musteri-portali', 'api', 'ozellik/randevu-ucu');

// randevu/sunucu
const sunucu = repoDir('sunucu');
commit(sunucu, 'can', 'İlk sürüm', {
  'README.md': `# Randevu servisi\n\nŞubelerin randevu takvimini yönetir. **Demo verisi.**\n`,
  'src/takvim.ts': `export function bosSaatler(dolu: string[], tum: string[]): string[] {\n  return tum.filter((s) => !dolu.includes(s));\n}\n`,
});
commit(sunucu, 'can', 'Takvim testleri', {
  'src/takvim.test.ts': `import { bosSaatler } from "./takvim.ts";\n\nif (bosSaatler(["09:00"], ["09:00", "10:00"]).join() !== "10:00") throw new Error("boş saatler yanlış");\nconsole.log("\\x1b[32m✓ takvim testleri geçti\\x1b[0m");\n`,
});
// Phase 12: CI runs the test on every push (a runner must be connected; otherwise the run waits in the queue).
commit(sunucu, 'can', 'CI: takvim testleri her push\'ta', {
  '.tayyar/ci.yml': `on: [push, pull_request]\n\njobs:\n  test:\n    image: node:22-alpine\n    timeout: 10\n    steps:\n      - name: Takvim testleri\n        run: node --experimental-strip-types src/takvim.test.ts\n`,
});
push(sunucu, 'can', 'randevu', 'sunucu', 'main');
rmSync(work, { recursive: true, force: true });

// --- issues (Phase 11) ----------------------------------------------------------
const W = '/repos/musteri-portali/web';
await as.elif.post(`${W}/labels/suggested`);
await as.elif.post(`${W}/labels`, { name: 'erişilebilirlik', color: '#5319e7', description: 'Ekran okuyucu, kontrast, klavye' });
/** can (REPORTER) reports; elif (MAINTAINER) labels and assigns. */
async function issue(by, title, body, { labels = [], assignees = [] } = {}) {
  const created = await as[by].post(`${W}/issues`, { title, body });
  if (labels.length) await as.elif.call('PUT', `${W}/issues/${created.number}/labels`, { labels });
  if (assignees.length) await as.elif.call('PUT', `${W}/issues/${created.number}/assignees`, { usernames: assignees });
  return created.number;
}
const loginBug = await issue(
  'can',
  'Hatalı parolada mesaj görünmüyor',
  '## Adımlar\n\n1. Giriş ekranını açın\n2. Yanlış parola girin\n3. **Giriş** düğmesine basın\n\n**Beklenen:** "Kullanıcı adı veya parola hatalı" mesajı\n**Olan:** Sayfa hiçbir şey söylemiyor',
  { labels: ['hata'], assignees: ['mehmet'] },
);
const contrast = await issue('can', 'Koyu temada açıklama yazıları okunmuyor', 'Koyu temada gri yazılar arka planla karışıyor. Kontrast oranı 3:1 civarında.', {
  labels: ['hata', 'erişilebilirlik'],
  assignees: ['mehmet'],
});
const dates = await issue('mehmet', 'Tarihler gün.ay.yıl biçiminde gösterilsin', 'Randevu listesinde tarihler `2026-03-14` gibi görünüyor; `14.03.2026` olmalı.', { labels: ['iyileştirme'], assignees: ['elif'] });
await as.elif.post(`${W}/issues/${dates}/comments`, { body: 'Sürüm 1.0.0 ile geldi, kapatıyorum.' });
await as.elif.post(`${W}/issues/${dates}/close`, { closeReason: 'completed' });
const ie = await issue('can', 'Internet Explorer 11 desteği', 'Bazı şubelerde eski bilgisayarlar var; portal açılmıyor.', { labels: ['soru'] });
await as.elif.post(`${W}/issues/${ie}/comments`, { body: 'IE 11 artık desteklenmiyor; şubelere güncel tarayıcı kurulumu planlandı.' });
await as.elif.post(`${W}/issues/${ie}/close`, { closeReason: 'not_planned' });
await issue('mehmet', 'Kurulum belgesine HTTPS sertifikası adımı eklensin', 'Yeni geliştiriciler yerel sertifikayı nasıl kuracaklarını bilmiyor.', { labels: ['belgeler'] });
await as.can.post(`${W}/issues/${contrast}/comments`, { body: 'Ekran görüntüsü için ekip kanalına bakabilirsiniz; özellikle tarih satırları zor okunuyor.' });
console.log('issue\'lar musteri-portali/web');

// --- pull requests, reviews, releases ----------------------------------------
const pr1 = await as.mehmet.post(`${W}/pulls`, {
  title: 'Giriş ekranı',
  body: `Kullanıcı adı ve parolayla giriş formunu ekler.\n\n- [x] Form\n- [x] Hatalı girişte mesaj\n- [ ] Parolamı unuttum bağlantısı (ayrı PR)\n\nFixes #${loginBug}`,
  source: 'ozellik/giris-ekrani',
  target: 'main',
});
await as.mehmet.call('PUT', `${W}/pulls/${pr1.number}/reviewers`, { usernames: ['elif'], required: ['elif'] });
const head1 = (await as.elif.get(`${W}/pulls/${pr1.number}`)).headOid;
await as.elif.post(`${W}/pulls/${pr1.number}/reviews`, { action: 'approve', body: 'Güzel olmuş, hata mesajı da anlaşılır. 👍', expectedHeadOid: head1 });
await as.elif.post(`${W}/pulls/${pr1.number}/merge`, { method: 'merge', expectedHeadOid: head1 });

const pr2 = await as.mehmet.post(`${W}/pulls`, {
  title: 'Koyu tema desteği',
  body: `İşletim sistemi koyu temadaysa portal da koyu açılır.\n\nCloses #${contrast}`,
  source: 'ozellik/koyu-tema',
  target: 'main',
});
await as.mehmet.call('PUT', `${W}/pulls/${pr2.number}/reviewers`, { usernames: ['elif'], required: [] });
const head2 = (await as.elif.get(`${W}/pulls/${pr2.number}`)).headOid;
await as.elif.post(`${W}/pulls/${pr2.number}/reviews`, { action: 'request_changes', body: 'Kontrast yeterli değil gibi; `--yazi` rengini biraz açalım mı?', expectedHeadOid: head2 });
await as.mehmet.post(`${W}/pulls/${pr2.number}/comments`, { body: 'Haklısın, bakıyorum. Erişilebilirlik kontrolünden de geçireceğim.' });

await as.elif.post('/repos/musteri-portali/api/pulls', {
  title: 'Randevu listesi uç noktası',
  body: 'Henüz taslak: veritabanı bağlantısı sonraki adımda.',
  source: 'ozellik/randevu-ucu',
  target: 'main',
  draft: true,
});
await as.ayse.post(`${W}/releases`, { tagName: 'v1.0.0', target: 'main', title: 'Sürüm 1.0.0', notes: '## Yenilikler\n\n- Randevu listesi\n- Giriş ekranı\n- Türkçe tarih biçimi' });
await as.can.post('/repos/randevu/sunucu/releases', { tagName: 'v0.1.0', target: 'main', title: 'İlk deneme sürümü', notes: 'Takvimde boş saatleri bulur.', prerelease: true });

const burak = users.burak;
await admin.post(`/admin/users/${burak.id}/suspend`, { reason: 'Demo: ayrılan çalışan' });
console.log('seed-demo: tamam. Kullanıcılar: ayse, mehmet, elif, can (aktif), zeynep (davet bekliyor), burak (askıda).');

// Load test (docs/development/LOAD_TEST_2026-12.md). Runs ON a test server, never on
// production data: inside a node:20 container with --network host, files in /load.
// Each virtual user (VU) talks to nginx from its own source IP (10.99.0.<n>, added
// to a dummy interface beforehand), like separate people on the company network;
// mode "nat" puts every VU on one IP. Setup creates users lt01..ltNN with a random
// password kept only in /load/state.json; the admin login is read from
// /load/admin.json ({ "username", "password" }).
//   node load-test.mjs setup <users>
//   node load-test.mjs run <vus> <seconds> <think:normal|busy> <mode:multi|nat> <label>
// TLS verification is off: the test reaches nginx by its container IP.
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const NGINX = { host: process.env.NGINX_HOST ?? '172.20.0.3', port: 8443 };
const ORIGIN = process.env.LOAD_ORIGIN ?? 'https://127.0.0.1:9443';
const WORK = '/load/work';
const STATE = '/load/state.json';
const SHARED = 'lt01/ortak';

const ipFor = (vu, mode) => `10.99.0.${mode === 'nat' ? 60 : vu}`;

// ---------- HTTP client (one keep-alive agent per VU, bound to its source IP) ----------
class Client {
  constructor(localAddress) {
    this.agent = new https.Agent({ keepAlive: true, maxSockets: 6, localAddress, rejectUnauthorized: false });
    this.cookies = new Map();
    this.csrf = null;
  }
  req(method, path, body, extra = {}) {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const headers = { host: new URL(ORIGIN).host, accept: extra.accept ?? 'application/json', origin: ORIGIN };
    if (payload) { headers['content-type'] = 'application/json'; headers['content-length'] = payload.length; }
    if (method !== 'GET' && this.csrf) headers['x-csrf-token'] = this.csrf;
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const t0 = performance.now();
    return new Promise((resolve) => {
      const r = https.request({ ...NGINX, method, path, headers, agent: this.agent, timeout: 120_000 }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          for (const c of res.headers['set-cookie'] ?? []) {
            const [kv] = c.split(';');
            const i = kv.indexOf('=');
            this.cookies.set(kv.slice(0, i), kv.slice(i + 1));
          }
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* html */ }
          resolve({ status: res.statusCode, json, bytes: text.length, ms: performance.now() - t0 });
        });
      });
      r.on('timeout', () => r.destroy(new Error('timeout')));
      r.on('error', (e) => resolve({ status: 0, json: null, error: e.message, ms: performance.now() - t0 }));
      if (payload) r.write(payload);
      r.end();
    });
  }
  async login(username, password) {
    const r = await this.req('POST', '/api/v1/auth/login', { login: username, password });
    if (r.status !== 200 && r.status !== 204) throw new Error(`login ${username}: ${r.status} ${JSON.stringify(r.json)}`);
    const s = await this.req('GET', '/api/v1/auth/session');
    this.csrf = s.json?.csrfToken;
    return r;
  }
}

// ---------- git over HTTPS through a per-VU CONNECT proxy (keeps the VU's source IP) ----------
function startProxy(localAddress) {
  const srv = http.createServer();
  srv.on('connect', (req, sock, head) => {
    const up = net.connect({ ...NGINX, localAddress }, () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(sock); sock.pipe(up);
    });
    up.on('error', () => sock.destroy());
    sock.on('error', () => up.destroy());
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ port: srv.address().port, close: () => srv.close() })));
}

function git(args, { cwd, user, pat, proxy }) {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`${user}:${pat}`).toString('base64')}`,
    GIT_CONFIG_KEY_1: 'http.proxy', GIT_CONFIG_VALUE_1: `http://127.0.0.1:${proxy}`,
    GIT_CONFIG_KEY_2: 'http.sslVerify', GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: 'user.name', GIT_CONFIG_VALUE_3: user,
    GIT_AUTHOR_EMAIL: `${user}@prova.local`, GIT_COMMITTER_EMAIL: `${user}@prova.local`,
  };
  const t0 = performance.now();
  return new Promise((resolve) => {
    const p = spawn('git', args, { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ ok: code === 0, ms: performance.now() - t0, err: err.slice(-300) }));
  });
}

// ---------- setup: users, PATs, shared repository with a small site and CI ----------
async function setup(n) {
  const cred = JSON.parse(readFileSync('/load/admin.json', 'utf8'));
  const password = `Yt-${randomBytes(18).toString('base64url')}`;
  const admin = new Client('10.99.0.59');
  const r = await admin.req('POST', '/api/v1/auth/login', { login: cred.username, password: cred.password });
  if (r.status >= 300) throw new Error(`admin login ${r.status}`);
  admin.csrf = (await admin.req('GET', '/api/v1/auth/session')).json.csrfToken;
  const users = [];
  for (let i = 1; i <= n; i++) {
    const username = `lt${String(i).padStart(2, '0')}`;
    const c = await admin.req('POST', '/api/v1/admin/users', { username, email: `${username}@prova.local`, displayName: `Load ${i}`, delivery: 'link' });
    if (c.status !== 201) throw new Error(`create ${username}: ${c.status} ${JSON.stringify(c.json)}`);
    const token = new URL(c.json.link.url).hash.replace(/^#token=/, '');
    const anon = new Client(ipFor(i, 'multi'));
    const a = await anon.req('POST', '/api/v1/auth/password/reset', { token, newPassword: password });
    if (a.status >= 300) throw new Error(`activate ${username}: ${a.status} ${JSON.stringify(a.json)}`);
    const u = new Client(ipFor(i, 'multi'));
    await u.login(username, password);
    const p = await u.req('POST', '/api/v1/auth/tokens', { name: 'yuk', scopes: ['repository:read', 'repository:write'], expiresInDays: 7 });
    if (p.status !== 201) throw new Error(`pat ${username}: ${p.status} ${JSON.stringify(p.json)}`);
    users.push({ username, pat: p.json.token });
    process.stdout.write(`${username} `);
  }
  // lt01 owns the shared repository; everyone else is a developer on it
  const owner = new Client(ipFor(1, 'multi'));
  await owner.login('lt01', password);
  const cr = await owner.req('POST', '/api/v1/repos/lt01', { slug: 'ortak', description: 'Load test shared site' });
  if (cr.status !== 201) throw new Error(`repo: ${cr.status} ${JSON.stringify(cr.json)}`);
  for (const u of users.slice(1)) {
    const c = await owner.req('POST', `/api/v1/repos/${SHARED}/collaborators`, { username: u.username, role: 'DEVELOPER' });
    if (c.status >= 300) throw new Error(`collab ${u.username}: ${c.status} ${JSON.stringify(c.json)}`);
  }
  // a site of ~2 MB: pages, styles, scripts, images; one file per VU to edit; CI config
  const dir = `${WORK}/seed`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(`${dir}/.tayyar`, { recursive: true });
  for (const d of ['pages', 'css', 'js', 'img', 'kisiler']) mkdirSync(`${dir}/${d}`);
  const lorem = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. ';
  for (let i = 0; i < 80; i++) writeFileSync(`${dir}/pages/sayfa-${i}.html`, `<!doctype html><title>Sayfa ${i}</title>\n<main>\n${lorem.repeat(120)}\n</main>\n`);
  for (let i = 0; i < 30; i++) writeFileSync(`${dir}/css/stil-${i}.css`, `.k${i} { color: #${i}${i}0; }\n`.repeat(200));
  for (let i = 0; i < 30; i++) writeFileSync(`${dir}/js/kod-${i}.js`, `export function f${i}(x) { return x * ${i}; }\n`.repeat(150));
  for (let i = 0; i < 15; i++) writeFileSync(`${dir}/img/resim-${i}.bin`, randomBytes(60_000));
  for (let i = 1; i <= n; i++) writeFileSync(`${dir}/kisiler/lt${String(i).padStart(2, '0')}.md`, `# lt${i}\n\n0\n`);
  writeFileSync(`${dir}/README.md`, '# Shared site\n\nFor the load test.\n');
  writeFileSync(`${dir}/.tayyar/ci.yml`, 'jobs:\n  test:\n    image: node:20\n    steps:\n      - node -e "let s=0;for(let i=0;i<2e8;i++)s+=i;console.log(s)"\n');
  const proxy = await startProxy(ipFor(1, 'multi'));
  const g = { cwd: dir, user: 'lt01', pat: users[0].pat, proxy: proxy.port };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'first version'], ['push', '-q', `${ORIGIN}/${SHARED}.git`, 'main']]) {
    const res = await git(args, g);
    if (!res.ok) throw new Error(`git ${args[0]}: ${res.err}`);
  }
  proxy.close();
  writeFileSync(STATE, JSON.stringify({ password, users }, null, 2), { mode: 0o600 });
  console.log('\nsetup done');
}

// ---------- the workload ----------
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Stats {
  constructor() { this.m = new Map(); this.reqs = 0; }
  add(name, ms, status) {
    if (!this.m.has(name)) this.m.set(name, { ms: [], codes: {} });
    const e = this.m.get(name);
    e.ms.push(ms);
    e.codes[status] = (e.codes[status] ?? 0) + 1;
  }
  summary() {
    const out = {};
    for (const [k, { ms, codes }] of [...this.m].sort()) {
      const s = [...ms].sort((a, b) => a - b);
      const q = (p) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
      out[k] = { n: s.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: Math.round(s.at(-1)), codes };
    }
    return out;
  }
}

async function vuLoop(vu, user, password, ctx) {
  const { stats, deadline, think, mode } = ctx;
  const c = new Client(ipFor(vu, mode));
  const call = async (name, method, path, body, extra) => {
    const r = await c.req(method, path, body, extra);
    stats.add(name, r.ms, r.status);
    stats.reqs++;
    return r;
  };
  const lr = await c.req('POST', '/api/v1/auth/login', { login: user.username, password });
  stats.add('auth.login', lr.ms, lr.status);
  c.csrf = (await call('auth.session', 'GET', '/api/v1/auth/session')).json?.csrfToken;

  const proxy = await startProxy(ipFor(vu, mode));
  const repoDir = `${WORK}/vu${vu}`;
  rmSync(repoDir, { recursive: true, force: true });
  const g = { user: user.username, pat: user.pat, proxy: proxy.port };
  const timed = async (name, args, cwd) => { const r = await git(args, { ...g, cwd }); stats.add(name, r.ms, r.ok ? 'ok' : 'fail'); if (!r.ok) ctx.errors.push(`${name} ${user.username}: ${r.err}`); return r; };
  await timed('git.clone', ['clone', '-q', `${ORIGIN}/${SHARED}.git`, repoDir], WORK);
  const branch = `yuk-${user.username}`;
  let edits = 0;
  const api = `/api/v1/repos/${SHARED}`;
  const myFile = `kisiler/${user.username}.md`;

  // one "page view" = the HTML shell from Next plus the API calls the page makes in the browser
  const page = async (htmlPath, calls) => {
    await call('web.html', 'GET', htmlPath, undefined, { accept: 'text/html' });
    await call('api.session', 'GET', '/api/v1/auth/session');
    await call('api.notif-count', 'GET', '/api/v1/notifications/count');
    await Promise.all(calls.map(([name, path]) => call(name, 'GET', path)));
  };
  const views = [
    () => page(`/${SHARED}`, [['api.repo', api], ['api.refs', `${api}/refs`], ['api.tree', `${api}/tree?ref=main`], ['api.readme', `${api}/readme?ref=main`], ['api.releases', `${api}/releases?page=1`]]),
    () => page(`/${SHARED}/blob/main/pages/sayfa-${Math.floor(Math.random() * 80)}.html`, [['api.repo', api], ['api.refs', `${api}/refs`], ['api.blob', `${api}/blob?ref=main&path=pages%2Fsayfa-${Math.floor(Math.random() * 80)}.html`]]),
    () => page(`/${SHARED}/commits/main`, [['api.repo', api], ['api.commits', `${api}/commits?ref=main`]]),
    () => page(`/${SHARED}/pulls`, [['api.repo', api], ['api.pulls', `${api}/pulls?state=all&page=1`]]),
    () => page(`/${SHARED}/ci`, [['api.repo', api], ['api.ci-runs', `${api}/ci/runs`]]),
    () => page(`/`, [['api.repos', '/api/v1/repos?page=1']]),
    () => page(`/${SHARED}/blame/main/${myFile}`, [['api.repo', api], ['api.blame', `${api}/blame?ref=main&path=${encodeURIComponent('css/stil-3.css')}`]]),
  ];

  const actions = [
    [60, async () => pick(views)()],
    [8, async () => call('api.search', 'GET', `${api}/search/code?q=${pick(['sayfa', 'color', 'return', 'lorem'])}`)],
    [15, async () => { // edit own file, commit, push to own branch (each push starts a CI run)
      edits++;
      writeFileSync(`${repoDir}/${myFile}`, `# ${user.username}\n\n${edits} ${Date.now()}\n`);
      await git(['checkout', '-q', '-B', branch], { ...g, cwd: repoDir });
      await git(['commit', '-qam', `edit ${edits}`], { ...g, cwd: repoDir });
      await timed('git.push', ['push', '-q', '-f', 'origin', branch], repoDir);
    }],
    [10, async () => { // pull request: open, look at it, comment, merge (squash), sync
      const ls = await git(['ls-remote', 'origin', branch], { ...g, cwd: repoDir });
      if (!ls.ok) return;
      const pr = await call('pr.create', 'POST', `${api}/pulls`, { title: `${user.username} update ${edits}`, source: branch, target: 'main' });
      if (pr.status !== 201) { const k = `pr.create ${pr.status} ${pr.json?.code ?? pr.json?.message ?? ''}`; ctx.notes[k] = (ctx.notes[k] ?? 0) + 1; return; }
      const num = pr.json.number;
      await page(`/${SHARED}/pull/${num}`, [['api.pull', `${api}/pulls/${num}`], ['api.pull-timeline', `${api}/pulls/${num}/timeline`], ['api.pull-files', `${api}/pulls/${num}/files`]]);
      await sleep(think());
      await call('pr.comment', 'POST', `${api}/pulls/${num}/comments`, { body: 'Kontrol ettim, uygun.' });
      const head = (await call('api.pull', 'GET', `${api}/pulls/${num}`)).json?.headOid ?? pr.json.headOid;
      const m = await call('pr.merge', 'POST', `${api}/pulls/${num}/merge`, { method: 'squash', expectedHeadOid: head });
      if (m.status >= 300) ctx.errors.push(`pr.merge ${m.status} ${JSON.stringify(m.json)}`);
      await timed('git.fetch', ['fetch', '-q', 'origin', 'main'], repoDir);
      await git(['checkout', '-q', '-B', branch, 'origin/main'], { ...g, cwd: repoDir });
    }],
    [4, async () => { // a fresh clone (new laptop, CI-like)
      const d = `${WORK}/clone-${vu}-${Date.now()}`;
      await timed('git.clone', ['clone', '-q', `${ORIGIN}/${SHARED}.git`, d], WORK);
      rmSync(d, { recursive: true, force: true });
    }],
    [3, async () => page('/notifications', [['api.notifications', '/api/v1/notifications?filter=all&page=1']])],
  ];
  const total = actions.reduce((s, [w]) => s + w, 0);
  while (Date.now() < deadline) {
    let r = Math.random() * total;
    const [, fn] = actions.find(([w]) => (r -= w) < 0) ?? actions[0];
    try { await fn(); } catch (e) { ctx.errors.push(`${user.username}: ${e.message}`); }
    await sleep(think());
  }
  proxy.close();
}

async function run(vus, seconds, thinkMode, mode, label) {
  const { password, users } = JSON.parse(readFileSync(STATE, 'utf8'));
  const think = thinkMode === 'busy' ? () => 300 + Math.random() * 700 : () => 3000 + Math.random() * 7000;
  const ctx = { stats: new Stats(), deadline: Date.now() + seconds * 1000, think, mode, errors: [], notes: {} };
  const started = new Date().toISOString();
  const t0 = Date.now();
  // ramp up over 10 s, like people arriving
  const tasks = users.slice(0, vus).map((u, i) => sleep((i * 10_000) / vus).then(() => vuLoop(i + 1, u, password, ctx)));
  const tick = setInterval(() => process.stdout.write(`[${label}] ${Math.round((Date.now() - t0) / 1000)}s reqs=${ctx.stats.reqs} errors=${ctx.errors.length}\n`), 15_000);
  await Promise.all(tasks);
  clearInterval(tick);
  const dur = (Date.now() - t0) / 1000;
  const result = { label, vus, seconds: dur, think: thinkMode, mode, started, finished: new Date().toISOString(), rps: +(ctx.stats.reqs / dur).toFixed(1), results: ctx.stats.summary(), errors: ctx.errors.slice(0, 40), errorCount: ctx.errors.length, notes: ctx.notes };
  mkdirSync('/load/results', { recursive: true });
  writeFileSync(`/load/results/${label}.json`, JSON.stringify(result, null, 2));
  appendFileSync('/load/results/index.txt', `${label} ${started} ${result.finished}\n`);
  console.log(JSON.stringify({ label, rps: result.rps, errorCount: result.errorCount }, null, 0));
}

mkdirSync(WORK, { recursive: true });
const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'setup') await setup(+a[0]);
else if (cmd === 'run') await run(+a[0], +a[1], a[2] ?? 'normal', a[3] ?? 'multi', a[4] ?? `run-${Date.now()}`);
else { console.error('usage: setup <n> | run <vus> <seconds> <normal|busy> <multi|nat> <label>'); process.exit(2); }
process.exit(0);

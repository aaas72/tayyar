#!/usr/bin/env node
// Code search benchmark (ADR-068, Phase 17 S9): generates synthetic code,
// pushes it into repositories the way a user would (API + git over HTTP(S)),
// waits for the index and measures search response times end to end.
// Every file is made up from a fixed seed: never real company code.
//
//   BENCH_URL=https://127.0.0.1:8443 BENCH_LOGIN=… BENCH_PASSWORD=… \
//   NODE_EXTRA_CA_CERTS=.staging/tls/ca.crt BENCH_GIT_CA=.staging/tls/ca.crt \
//   node scripts/code-search-bench.mjs seed|wait|measure|all
//
//   seed     creates BENCH_REPOS repositories (default 100) of BENCH_REPO_MB
//            (default 10) MB of code each under the login's namespace;
//            existing ones are skipped, so it can be resumed
//   wait     waits until the index has every repository (admin status)
//   measure  runs the query set BENCH_RUNS times (default 20) and prints
//            p50/p95/max per query and overall; BENCH_OUT=file.json saves it
//   all      seed, wait, measure
//
// Local installations only (127.0.0.1/localhost). The login must be an ACTIVE
// ADMIN (wait reads /admin/code-search). No shell: git runs with an argument
// array; the token goes to git through the environment, not the command line.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const BASE = (process.env.BENCH_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const LOGIN = process.env.BENCH_LOGIN;
const PASSWORD = process.env.BENCH_PASSWORD;
const REPOS = Number(process.env.BENCH_REPOS ?? 100);
const REPO_MB = Number(process.env.BENCH_REPO_MB ?? 10);
const RUNS = Number(process.env.BENCH_RUNS ?? 20);
const PREFIX = 'olcum-';
const command = process.argv[2];

function fail(message) {
  console.error(`code-search-bench: ${message}`);
  process.exit(1);
}
if (!['seed', 'wait', 'measure', 'all', 'generate'].includes(command ?? '')) fail('usage: seed | wait | measure | all');
if (command !== 'generate') {
  if (!LOGIN || !PASSWORD) fail('BENCH_LOGIN and BENCH_PASSWORD are required.');
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) fail(`Local installations only: ${BASE}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- synthetic code ----------------------------------------------------------

/** mulberry32: the same seed gives the same code on every machine. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ['ka', 'le', 'mi', 'ro', 'su', 'ta', 'ne', 'bi', 'lo', 'ya', 'de', 'ku', 'ze', 'po', 'ra', 'si', 'mo', 'ga', 'te', 'nu', 'fe', 'di', 'ha', 'vo'];
/** 4000 made-up words; picked with a Zipf-like skew so some are everywhere and most are rare. */
const WORDS = (() => {
  const r = rng(7);
  const set = new Set();
  while (set.size < 4000) {
    const n = 2 + Math.floor(r() * 3);
    let w = '';
    for (let i = 0; i < n; i++) w += SYLLABLES[Math.floor(r() * SYLLABLES.length)];
    set.add(w);
  }
  return [...set];
})();
const cap = (w) => w[0].toUpperCase() + w.slice(1);

function generator(seed) {
  const r = rng(seed);
  const word = () => WORDS[Math.min(WORDS.length - 1, Math.floor(WORDS.length * r() ** 3))];
  const ident = () => word() + cap(word());
  const pick = (list) => list[Math.floor(r() * list.length)];
  const LANG = {
    ts: () => {
      const f = ident();
      return `export function ${f}(${word()}: string, ${word()}: number): boolean {\n  const ${word()} = ${ident()}(${word()});\n  if (${word()} > ${Math.floor(r() * 100)}) return ${ident()}.has(${word()});\n  // ${word()} ${word()} ${word()}\n  return false;\n}\n\n`;
    },
    py: () => `def ${word()}_${word()}(${word()}, ${word()}=None):\n    """${cap(word())} ${word()} ${word()}."""\n    ${word()} = ${word()}_${word()}(${word()})\n    return ${word()} or ${Math.floor(r() * 100)}\n\n\n`,
    go: () => `func ${cap(ident())}(${word()} string) (int, error) {\n\t${word()} := ${word()}.${cap(word())}(${word()})\n\tif ${word()} == nil {\n\t\treturn 0, nil\n\t}\n\treturn ${Math.floor(r() * 1000)}, nil\n}\n\n`,
    java: () => `    public ${pick(['int', 'String', 'boolean'])} ${ident()}(${cap(word())} ${word()}) {\n        ${cap(word())} ${word()} = new ${cap(ident())}();\n        return ${word()}.${ident()}();\n    }\n\n`,
    md: () => `## ${cap(word())} ${word()}\n\n${cap(word())} ${word()} ${word()} ${word()} ${word()}, ${word()} ${word()} ${word()}. ${cap(word())} \`${ident()}\` ${word()} ${word()}.\n\n`,
    sql: () => `SELECT ${word()}, ${word()} FROM ${word()}_${word()} WHERE ${word()} = '${word()}' ORDER BY ${word()};\n`,
  };
  const EXT = ['ts', 'ts', 'ts', 'py', 'py', 'go', 'java', 'md', 'sql'];
  /** One file of about `bytes` bytes; `needle` is planted once when given. */
  function file(ext, bytes, needle) {
    let out = ext === 'java' ? `public class ${cap(ident())} {\n` : ext === 'go' ? `package ${word()}\n\n` : '';
    const at = needle ? Math.floor(r() * bytes) : -1;
    while (out.length < bytes) {
      if (at >= 0 && out.length >= at && !out.includes(needle)) out += `${ext === 'py' || ext === 'md' ? '#' : '//'} ${needle} ${word()}\n`;
      out += LANG[ext]();
    }
    return ext === 'java' ? `${out}}\n` : out;
  }
  return { r, word, ext: () => pick(EXT), file };
}

/** The files of repository n: about REPO_MB MB in ~8 KB files, three planted needles. */
function repoFiles(n) {
  const g = generator(1000 + n);
  const files = {};
  let total = 0;
  let i = 0;
  const needles = new Set([3, 97, 401].map((k) => k % Math.max(1, Math.floor((REPO_MB * 1024 * 1024) / 8192))));
  while (total < REPO_MB * 1024 * 1024) {
    const ext = g.ext();
    const dir = `${g.word()}/${g.word()}`;
    const path = `${ext === 'md' ? 'docs' : 'src'}/${dir}/${g.word()}_${i}.${ext}`;
    const content = g.file(ext, 4096 + Math.floor(g.r() * 8192), needles.has(i) ? `needleunique${n}x${i}` : null);
    files[path] = content;
    total += content.length;
    i++;
  }
  files['README.md'] = `# Benchmark repository ${n}\n\nSynthetic content generated to measure code search (scripts/code-search-bench.mjs). It does not belong to a real project.\n`;
  return files;
}

// --- API --------------------------------------------------------------------

async function fetchPatiently(url, init) {
  for (let attempt = 0; ; attempt++) {
    const started = performance.now();
    const res = await fetch(url, init);
    if (res.status !== 429 || attempt === 20) return { res, ms: performance.now() - started };
    const wait = Number(res.headers.get('retry-after') ?? 10);
    await sleep(wait * 1000);
  }
}

async function session() {
  const headers = { Origin: BASE, 'Content-Type': 'application/json' };
  const { res } = await fetchPatiently(`${BASE}/api/v1/auth/login`, { method: 'POST', headers, body: JSON.stringify({ login: LOGIN, password: PASSWORD }) });
  if (!res.ok) fail(`sign-in failed (${res.status}).`);
  const body = await res.json();
  if (body.status !== 'ACTIVE') fail(`session ${body.status}; an administrator without two-step verification is needed.`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const info = await (await fetch(`${BASE}/api/v1/auth/session`, { headers: { Cookie: cookie } })).json();
  const auth = { ...headers, Cookie: cookie, 'X-CSRF-Token': info.csrfToken };
  const call = async (method, path, body) => {
    const { res: r, ms } = await fetchPatiently(`${BASE}/api/v1${path}`, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null, ms };
  };
  return { username: info.user.username, call };
}

const ok = (r, what) => {
  if (r.status >= 400) fail(`${what} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
};

// --- seed -------------------------------------------------------------------

function git(dir, args, env = {}) {
  const r = spawnSync('git', ['-c', 'credential.helper=', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Olcum Betigi',
      GIT_AUTHOR_EMAIL: 'olcum@example.test',
      GIT_COMMITTER_NAME: 'Olcum Betigi',
      GIT_COMMITTER_EMAIL: 'olcum@example.test',
      ...env,
    },
  });
  if (r.status !== 0) fail(`git ${args[0]}: ${r.stderr.slice(-400)}`);
  return r.stdout.trim();
}

async function seed(s) {
  const token = ok(await s.call('POST', '/auth/tokens', { name: 'code-search-bench', scopes: ['repository:read', 'repository:write'], expiresInDays: 1 }), 'access token').token;
  // the token reaches git as an HTTP header set through the environment (GIT_CONFIG_*)
  const basic = Buffer.from(`${s.username}:${token}`).toString('base64');
  const gitEnv = {
    GIT_CONFIG_COUNT: process.env.BENCH_GIT_CA ? '2' : '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    ...(process.env.BENCH_GIT_CA ? { GIT_CONFIG_KEY_1: 'http.sslCAInfo', GIT_CONFIG_VALUE_1: process.env.BENCH_GIT_CA } : {}),
  };
  const work = mkdtempSync(join(tmpdir(), 'tayyar-bench-'));
  try {
    let bytes = 0;
    for (let n = 0; n < REPOS; n++) {
      const slug = `${PREFIX}${String(n).padStart(3, '0')}`;
      const existing = await s.call('GET', `/repos/${s.username}/${slug}`);
      if (existing.status === 200 && !existing.body.isEmpty) continue;
      if (existing.status === 404) ok(await s.call('POST', `/repos/${s.username}`, { slug, description: 'Code search benchmark (synthetic)' }), `repo ${slug}`);
      const dir = join(work, slug);
      mkdirSync(dir);
      git(dir, ['init', '-q', '-b', 'main']);
      for (const [path, content] of Object.entries(repoFiles(n))) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
        bytes += content.length;
      }
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-q', '-m', 'Synthetic benchmark code']);
      git(dir, ['push', '-q', `${BASE}/${s.username}/${slug}.git`, '+main:main'], gitEnv);
      rmSync(dir, { recursive: true, force: true });
      console.log(`${slug} pushed (${(bytes / 1024 / 1024).toFixed(0)} MB in total)`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// --- wait ---------------------------------------------------------------------

async function waitIndexed(s) {
  const started = Date.now();
  for (;;) {
    const st = ok(await s.call('GET', '/admin/code-search'), 'dizin durumu');
    const r = st.repositories;
    console.log(`index: ${r.ready}/${r.total} ready, ${r.queued} queued, ${r.running} running, ${r.failed} failed · ${st.files} files · ${(st.diskBytes / 1024 / 1024).toFixed(0)} MB on disk`);
    if (r.queued + r.running === 0) {
      console.log(`index ready (waited ${((Date.now() - started) / 1000).toFixed(0)} s)`);
      return st;
    }
    await sleep(10_000);
  }
}

// --- measure ------------------------------------------------------------------

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

async function measure(s) {
  const common = WORDS[0];
  const mid = WORDS[400];
  const rare = WORDS[3900];
  const ns = s.username;
  const nth = (n) => `${PREFIX}${String(Math.min(n, REPOS - 1)).padStart(3, '0')}`;
  const QUERIES = [
    ['common word', common, null],
    ['medium frequency', mid, null],
    ['seyrek kelime', rare, null],
    ['rare (3 files per repo)', 'needleunique', null],
    ['very rare (a few repos)', `needleunique${Math.min(4, REPOS - 1)}x`, null],
    ['in one file (needle)', `needleunique${Math.min(42, REPOS - 1)}x97`, null],
    ['iki kelime', `${common} ${mid}`, null],
    ['tam ifade', `"return false"`, null],
    ['common + ext:py', `${common} ext:py`, null],
    ['orta + lang:go', `${mid} lang:go`, null],
    ['common + path:docs/', `${common} path:docs/`, null],
    ['case:yes', `${cap(mid)} case:yes`, null],
    ['repo: niteleyici', `${common} repo:${ns}/${nth(7)}`, null],
    ['short term in one repo', 'ka', `${ns}/${nth(11)}`],
    ['no results', 'wordfoundnowhere', null],
    ['2. sayfa', common, null, 2],
  ];
  const results = [];
  for (const [name, q, repo, page = 1] of QUERIES) {
    const params = new URLSearchParams({ q, page: String(page) });
    const path = repo ? `/repos/${repo}/search/code?${params}` : `/search/code?${params}`;
    const times = [];
    let last;
    for (let i = 0; i < RUNS; i++) {
      const r = await s.call('GET', path);
      if (r.status !== 200) fail(`${name}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      times.push(r.ms);
      last = r.body;
    }
    const sorted = [...times].sort((a, b) => a - b);
    const row = { name, q, repo, total: last.total, capped: last.capped, p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted.at(-1), times };
    results.push(row);
    console.log(`${name.padEnd(24)} ${String(last.total + (last.capped ? '+' : '')).padStart(6)} results · p50 ${row.p50.toFixed(0).padStart(5)} ms · p95 ${row.p95.toFixed(0).padStart(5)} ms · max ${row.max.toFixed(0).padStart(5)} ms`);
  }
  const all = results.flatMap((r) => r.times).sort((a, b) => a - b);
  const overall = { requests: all.length, p50: percentile(all, 50), p95: percentile(all, 95), max: all.at(-1) };
  console.log(`\ntotal ${overall.requests} requests · p50 ${overall.p50.toFixed(0)} ms · p95 ${overall.p95.toFixed(0)} ms · max ${overall.max.toFixed(0)} ms (target p95 < 2000 ms)`);
  return { overall, results };
}

// --- main ---------------------------------------------------------------------

if (command === 'generate') {
  // dry run: size and needles of one repository, without a server
  const files = repoFiles(Number(process.argv[3] ?? 0));
  const size = Object.values(files).reduce((a, c) => a + c.length, 0);
  console.log(JSON.stringify({ files: Object.keys(files).length, bytes: size, needles: Object.entries(files).filter(([, c]) => c.includes('needleunique')).map(([p]) => p) }));
  process.exit(0);
}

const s = await session();
const report = { url: BASE, repos: REPOS, repoMb: REPO_MB, runs: RUNS, at: new Date().toISOString() };
if (command === 'seed' || command === 'all') await seed(s);
if (command === 'wait' || command === 'all') report.index = await waitIndexed(s);
if (command === 'measure' || command === 'all') Object.assign(report, await measure(s));
if (process.env.BENCH_OUT && report.results) writeFileSync(process.env.BENCH_OUT, `${JSON.stringify(report, null, 2)}\n`);

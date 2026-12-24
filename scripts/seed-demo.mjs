#!/usr/bin/env node
// Demo data for a development installation (ADR-054): made-up users,
// projects, repositories with real git history, issues with labels, pull
// requests (one closing an issue), reviews, releases and a CI configuration (randevu/sunucu), created through the public API and git over HTTPS, the way a
// user would. Never real company data; never on production.
//
//   DEMO_ADMIN_LOGIN=… DEMO_ADMIN_PASSWORD=… pnpm db:seed:demo
//   DEMO_LOCALE=en … pnpm db:seed:demo     English content (ADR-084)
//
// The Turkish and English sets use different names (users, projects), so both
// can live in one installation; the English users have English as their
// account language, so the labels and messages the server makes are English.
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
import { DEMO_CONTENT } from './demo-content.mjs';

const BASE = (process.env.DEMO_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const adminLogin = process.env.DEMO_ADMIN_LOGIN;
const adminPassword = process.env.DEMO_ADMIN_PASSWORD;
const LOCALE = process.env.DEMO_LOCALE ?? 'tr';
if (LOCALE !== 'tr' && LOCALE !== 'en') fail(`DEMO_LOCALE must be tr or en: ${LOCALE}`);
if (!adminLogin || !adminPassword) fail('DEMO_ADMIN_LOGIN and DEMO_ADMIN_PASSWORD are required.');
if (process.env.NODE_ENV === 'production') fail('Demo data is never created in production.');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) fail(`Local installations only: ${BASE}`);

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
    console.log(`  rate limited, waiting ${wait} s…`);
    await sleep(wait * 1000);
  }
}

/** A logged-in API client. */
async function session(login, password) {
  const headers = { Origin: BASE, 'Content-Type': 'application/json' };
  const res = await fetchPatiently(`${BASE}/api/v1/auth/login`, { method: 'POST', headers, body: JSON.stringify({ login, password }) });
  if (!res.ok) fail(`${login} could not sign in (${res.status}).`);
  const body = await res.json();
  if (body.status !== 'ACTIVE') fail(`${login} session is ${body.status}; in development run with MFA_ENFORCE=false (ADR-052).`);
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

const C = DEMO_CONTENT[LOCALE];
const P = C.people;
const portal = C.projects.portal;
const booking = C.projects.booking;
const admin = await session(adminLogin, adminPassword);
const exists = await admin.call('GET', `/projects/${portal.slug}`, undefined, { ok: [404] });
if (exists.status === 200) {
  console.log(`seed-demo: the demo data is already there (${portal.slug}); nothing done.`);
  process.exit(0);
}

// --- users --------------------------------------------------------------
const users = {};
for (const [role, p] of Object.entries(P)) {
  const created = await admin.call(
    'POST',
    '/admin/users',
    { username: p.username, email: `${p.username}@example.test`, displayName: p.displayName, systemRole: p.systemRole, delivery: 'link' },
    { ok: [409] },
  );
  if (created.status === 409) fail(`user ${p.username} already exists; the demo data needs a database without these users.`);
  const { user, link } = created.body;
  if (role !== 'invited') {
    const password = randomBytes(18).toString('base64url');
    const token = new URL(link.url).hash.replace(/^#token=/, '');
    const r = await fetchPatiently(`${BASE}/api/v1/auth/password/reset`, { method: 'POST', headers: { Origin: BASE, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, newPassword: password }) });
    if (!r.ok) fail(`could not set the password of ${p.username} (${r.status}).`);
    users[role] = { ...user, password };
  }
  console.log(`user ${p.username}`);
}

const ACTIVE = ['pm', 'dev', 'maint', 'reporter'];
const as = {};
for (const role of ACTIVE) as[role] = await session(P[role].username, users[role].password);
// English demo users have English as their account language: labels, commit
// messages and notifications the server makes for them are English (ADR-084).
if (LOCALE !== 'tr') for (const role of ACTIVE) await as[role].call('PATCH', '/user/preferences', { locale: LOCALE });
const tokens = {};
for (const role of ACTIVE) {
  tokens[role] = (await as[role].post('/auth/tokens', { name: C.tokenName, scopes: ['repository:read', 'repository:write'], expiresInDays: 1 })).token;
}

// --- projects and repositories -------------------------------------------
const MEMBERS = {
  portal: [['maint', 'MAINTAINER'], ['dev', 'DEVELOPER'], ['reporter', 'REPORTER']],
  booking: [['reporter', 'MAINTAINER'], ['maint', 'DEVELOPER']],
  infra: [['dev', 'MAINTAINER']],
};
for (const [key, p] of Object.entries(C.projects)) {
  await as.pm.post('/projects', { slug: p.slug, name: p.name, description: p.description });
  for (const [role, memberRole] of MEMBERS[key]) await as.pm.post(`/projects/${p.slug}/members`, { username: P[role].username, role: memberRole });
  for (const r of Object.values(p.repos)) await as.pm.post(`/repos/${p.slug}`, r);
  console.log(`project ${p.slug}`);
}
await as.dev.post(`/repos/${P.dev.username}`, { ...C.personalRepo, initReadme: true });

// --- git history ----------------------------------------------------------
const work = mkdtempSync(join(tmpdir(), 'tayyar-demo-'));
let clock = Date.now() - 21 * 86_400_000;

function repoDir(name) {
  const dir = join(work, name);
  mkdirSync(dir);
  git(dir, 'pm', ['init', '-q', '-b', 'main']);
  return dir;
}
function git(dir, who, args) {
  const date = new Date(clock).toISOString();
  const { username, displayName } = P[who];
  const env = {
    PATH: process.env.PATH,
    HOME: work,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_AUTHOR_NAME: displayName,
    GIT_AUTHOR_EMAIL: `${username}@example.test`,
    GIT_COMMITTER_NAME: displayName,
    GIT_COMMITTER_EMAIL: `${username}@example.test`,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const r = spawnSync('git', ['-c', 'credential.helper=', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, env, encoding: 'utf8' });
  if (r.status !== 0) fail(`git ${args[0]}: ${r.stderr.slice(-400)}`);
  return r.stdout.trim();
}
function commit(dir, who, [message, files], hours = 5) {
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
  url.username = P[who].username;
  url.password = tokens[who];
  git(dir, who, ['push', '-q', url.toString(), `${branch}:${branch}`]);
}

// <portal>/web
const webRepo = portal.repos.web.slug;
const web = repoDir('web');
commit(web, 'pm', C.web.init);
commit(web, 'dev', C.web.list);
commit(web, 'maint', C.web.dates);
commit(web, 'dev', C.web.setupDoc);
push(web, 'pm', portal.slug, webRepo, 'main');
git(web, 'dev', ['checkout', '-q', '-b', C.web.loginBranch]);
commit(web, 'dev', C.web.loginForm);
commit(web, 'dev', C.web.loginError, 2);
push(web, 'dev', portal.slug, webRepo, C.web.loginBranch);
git(web, 'dev', ['checkout', '-q', 'main']);
git(web, 'dev', ['checkout', '-q', '-b', C.web.themeBranch]);
commit(web, 'dev', C.web.theme);
push(web, 'dev', portal.slug, webRepo, C.web.themeBranch);

// <portal>/api
const apiRepo = portal.repos.api.slug;
const api = repoDir('api');
commit(api, 'maint', C.api.init);
commit(api, 'maint', C.api.health);
push(api, 'maint', portal.slug, apiRepo, 'main');
git(api, 'maint', ['checkout', '-q', '-b', C.api.branch]);
commit(api, 'maint', C.api.draft);
push(api, 'maint', portal.slug, apiRepo, C.api.branch);

// <booking>/server
const serverRepo = booking.repos.server.slug;
const server = repoDir('server');
commit(server, 'reporter', C.server.init);
commit(server, 'reporter', C.server.tests);
// Phase 12: CI runs the test on every push (a runner must be connected; otherwise the run waits in the queue).
commit(server, 'reporter', C.server.ci);
push(server, 'reporter', booking.slug, serverRepo, 'main');
rmSync(work, { recursive: true, force: true });

// --- issues (Phase 11) ----------------------------------------------------------
const W = `/repos/${portal.slug}/${webRepo}`;
const L = C.labels;
await as.maint.post(`${W}/labels/suggested`);
await as.maint.post(`${W}/labels`, C.extraLabel);
/** The reporter (REPORTER) reports; the maintainer labels and assigns. */
async function issue(by, [title, body], { labels = [], assignees = [] } = {}) {
  const created = await as[by].post(`${W}/issues`, { title, body });
  if (labels.length) await as.maint.call('PUT', `${W}/issues/${created.number}/labels`, { labels });
  if (assignees.length) await as.maint.call('PUT', `${W}/issues/${created.number}/assignees`, { usernames: assignees.map((r) => P[r].username) });
  return created.number;
}
const I = C.issues;
const loginBug = await issue('reporter', I.loginBug, { labels: [L.bug], assignees: ['dev'] });
const contrast = await issue('reporter', I.contrast, { labels: [L.bug, C.extraLabel.name], assignees: ['dev'] });
const dates = await issue('dev', I.dates, { labels: [L.enhancement], assignees: ['maint'] });
await as.maint.post(`${W}/issues/${dates}/comments`, { body: I.datesDone });
await as.maint.post(`${W}/issues/${dates}/close`, { closeReason: 'completed' });
const ie = await issue('reporter', I.ie, { labels: [L.question] });
await as.maint.post(`${W}/issues/${ie}/comments`, { body: I.ieAnswer });
await as.maint.post(`${W}/issues/${ie}/close`, { closeReason: 'not_planned' });
await issue('dev', I.https, { labels: [L.documentation] });
await as.reporter.post(`${W}/issues/${contrast}/comments`, { body: I.contrastComment });
console.log(`issues ${portal.slug}/${webRepo}`);

// --- pull requests, reviews, releases ----------------------------------------
const R = C.pulls;
const pr1 = await as.dev.post(`${W}/pulls`, { title: R.login.title, body: R.login.body(loginBug), source: C.web.loginBranch, target: 'main' });
await as.dev.call('PUT', `${W}/pulls/${pr1.number}/reviewers`, { usernames: [P.maint.username], required: [P.maint.username] });
const head1 = (await as.maint.get(`${W}/pulls/${pr1.number}`)).headOid;
await as.maint.post(`${W}/pulls/${pr1.number}/reviews`, { action: 'approve', body: R.loginApproval, expectedHeadOid: head1 });
await as.maint.post(`${W}/pulls/${pr1.number}/merge`, { method: 'merge', expectedHeadOid: head1 });

const pr2 = await as.dev.post(`${W}/pulls`, { title: R.theme.title, body: R.theme.body(contrast), source: C.web.themeBranch, target: 'main' });
await as.dev.call('PUT', `${W}/pulls/${pr2.number}/reviewers`, { usernames: [P.maint.username], required: [] });
const head2 = (await as.maint.get(`${W}/pulls/${pr2.number}`)).headOid;
await as.maint.post(`${W}/pulls/${pr2.number}/reviews`, { action: 'request_changes', body: R.themeChanges, expectedHeadOid: head2 });
await as.dev.post(`${W}/pulls/${pr2.number}/comments`, { body: R.themeReply });

await as.maint.post(`/repos/${portal.slug}/${apiRepo}/pulls`, { title: R.draft.title, body: R.draft.body, source: C.api.branch, target: 'main', draft: true });
await as.pm.post(`${W}/releases`, { tagName: 'v1.0.0', target: 'main', ...C.releases.web });
await as.reporter.post(`/repos/${booking.slug}/${serverRepo}/releases`, { tagName: 'v0.1.0', target: 'main', ...C.releases.server, prerelease: true });

await admin.post(`/admin/users/${users.suspended.id}/suspend`, { reason: C.suspendReason });
const name = (role) => P[role].username;
console.log(`seed-demo: done. Users: ${ACTIVE.map(name).join(', ')} (active), ${name('invited')} (invited), ${name('suspended')} (suspended).`);

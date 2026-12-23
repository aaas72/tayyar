// Manual browser smoke test of the Phase 2–9 UI under the real CSP (Chrome DevTools Protocol).
// Not part of CI: needs a local Google Chrome, a running API + `next start` build, and an
// ACTIVE ADMIN account without MFA (e.g. a fresh one from `pnpm admin:create`).
//
//   node apps/web/scripts/ui-smoke.mjs http://127.0.0.1:3000 <admin-username> <admin-password>
//
// Walks: login gate, wrong password, password-only login (MFA off, ADR-061) or mandatory MFA
// enrollment (QR + TOTP + recovery codes) when MFA_ENABLED=true,
// user creation + one-time activation link, link reuse, PAT, role gate, projects and members
// (create, add member, member view, hidden project), repositories (create with README, browse,
// /raw headers, XSS in the README, settings, delete, ADMIN restore), Git over HTTPS through the
// web origin (Next.js rewrite) with a PAT made in the UI, clone box, history, commit diff, branches,
// compare, pull requests (open from compare, reviewer, comment, notifications, merge, branch
// delete), branch protection (rule in settings, refused direct push, line comment review,
// approval opens the merge), tags and releases (annotated tag, generated notes, publish, archive
// download, published tag refused on push, reader view), SSH keys (needs `git` and `ssh-keygen` on PATH), empty web storage,
// and checks that an injected inline handler is blocked and no CSP violation occurs otherwise.
// Phase 9: the API must send e-mail to Mailpit (SMTP_HOST/SMTP_PORT, SMTP_SECURITY=none) and
// UI_SMOKE_MAILPIT=<Mailpit web URL> points the script at it: the invitation arrives by e-mail,
// "forgot password" goes through the e-mail link, the audit page filters and exports, and the
// admin overview, users filters and chain check are walked.
// It creates users in the target database: run it only against a development database.
// UI_SMOKE_SHOTS=<dir> also saves light and dark screenshots of the main screens there
// (review aid for the design system, ADR-041; the files are not committed).
// Phase 11: labels (suggested set), an issue with payloads opened, labelled and assigned in the UI,
// "closes #N" in the pull request closes it on merge, #N links and the issue/pull number forwarding,
// the assignee's dashboard, comment and reopen.
// Phase 15: Pages (when the API has PAGES_DOMAIN): a site from a branch folder, the login hand-off, rollback,
// a pull request preview, and the refusal for a user without access.
// Phase 17: code search (box, results, line link, search after a push, go to file, index card) and the
// DEVELOPER not finding a repository they cannot read.
// Phase 18: blame (Kod | Blame switch, blocks by commit, the blame before a change with the payload
// as text, line mark, narrow screen) and the DEVELOPER refused.
// Phase 12: UI_SMOKE_CI=1 walks CI (a runner must be connected to the API): admin runner status,
// suggested configuration, secret, run with masked log, required check blocking a pull request.
// 2026-12 (ADR-077, 079, 080, 081): repository home shows contributors and languages; the ADMIN sets a password and
// deletes a user from the row menu; "Bilgisayarını bağla" is run by a real `sh` (needs `curl`; with UI_SMOKE_CA both curl
// and git trust that CA) and git then clones without a password; repository maintenance and the integrity check are
// started from the admin panel. The help page is walked topic by topic.
// Phase 10 staging over HTTPS: UI_SMOKE_TLS_CERT=<server certificate> makes Chrome accept
// exactly that key (SPKI pin, nothing else), UI_SMOKE_CA=<CA file> is git's CA bundle, and
// UI_SMOKE_SSH_URL=ssh://git@host:port also clones and pushes over SSH with the key added in the UI.
import { spawn } from "node:child_process";
import { createHash, createHmac, X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { join } from "node:path";

const [base, adminName, password] = process.argv.slice(2);
if (!base || !adminName || !password) {
  console.error("usage: node ui-smoke.mjs <webBase> <adminUsername> <adminPassword>");
  process.exit(2);
}
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-"));
const tlsPin = process.env.UI_SMOKE_TLS_CERT
  ? [`--ignore-certificate-errors-spki-list=${createHash("sha256").update(new X509Certificate(readFileSync(process.env.UI_SMOKE_TLS_CERT)).publicKey.export({ type: "spki", format: "der" })).digest("base64")}`]
  : [];
// Phase 15 staging: UI_SMOKE_HOST_RULES="MAP *.pages.staging.test 127.0.0.1" resolves the Pages domain.
const hostRules = process.env.UI_SMOKE_HOST_RULES ? [`--host-resolver-rules=${process.env.UI_SMOKE_HOST_RULES}`] : [];
const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=9333", ...tlsPin, ...hostRules, "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  target = await fetch("http://127.0.0.1:9333/json/list").then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const problems = [];
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  // window.prompt / confirm (ADMIN reasons, confirmations): accept with a reason.
  if (msg.method === "Page.javascriptDialogOpening") {
    ws.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: { accept: true, promptText: "UI duman testi gerekçesi" } }));
    return;
  }
  if (msg.method === "Log.entryAdded" && (msg.params.entry.level === "error" || /Content Security Policy/i.test(msg.params.entry.text))) problems.push(`log: ${msg.params.entry.text}`);
  if (msg.method === "Runtime.exceptionThrown") problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
});
const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expression) => {
  const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) throw new Error(`eval failed: ${expression}\n${JSON.stringify(res.result.exceptionDetails)}`);
  return res.result?.result?.value;
};
const waitFor = async (expression, what, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await evaluate(expression).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}; url=${await evaluate("location.href")}\n${(await evaluate("document.body.innerText")).slice(0, 600)}`);
};
const go = async (url) => { await send("Page.navigate", { url }); await sleep(300); };
// React tracks input values; set through the native setter and fire input.
const fill = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const submit = (formLabel) => evaluate(`document.querySelector('form[aria-label="${formLabel}"]').requestSubmit() ?? true`);
const setSelect = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const fillTextarea = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
/** A real git client, no shell, isolated config; the PAT goes in through the environment, never argv or output. */
const gitRun = (args, { cwd, token, sshKey } = {}) => new Promise((resolve) => {
  const home = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-home-"));
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  if (process.env.UI_SMOKE_CA) env.GIT_SSL_CAINFO = process.env.UI_SMOKE_CA;
  // Git runs GIT_SSH_COMMAND through sh: only our own mkdtemp paths go in.
  if (sshKey) env.GIT_SSH_COMMAND = `ssh -i ${sshKey} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${home}/known_hosts`;
  if (token) Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`${adminName}:${token}`).toString("base64")}` });
  const child = spawn("git", ["-c", "user.name=Duman Testi", "-c", "user.email=duman@example.test", "-c", "credential.helper=", "-c", "init.defaultBranch=main", ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], shell: false });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  child.on("close", (code) => { rmSync(home, { recursive: true, force: true }); resolve({ code, out }); });
});
/** A file chooser gets a file from disk, as if picked (CDP DOM.setFileInputFiles). */
const setFiles = async (selector, files) => {
  const { result: { root } } = await send("DOM.getDocument", { depth: 0 });
  const { result: { nodeIds } } = await send("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
  // the visible one: Next.js keeps visited pages hidden in the DOM
  let nodeId = 0;
  for (const id of nodeIds ?? []) {
    const { result } = await send("DOM.resolveNode", { nodeId: id });
    const shown = await send("Runtime.callFunctionOn", { objectId: result.object.objectId, functionDeclaration: "function () { return !!this.closest('[data-testid=drop-zone]') && this.closest('[data-testid=drop-zone]').getClientRects().length > 0; }", returnByValue: true });
    if (shown.result?.result?.value) { nodeId = id; break; }
  }
  if (!nodeId) throw new Error(`missing ${selector}`);
  await send("DOM.setFileInputFiles", { nodeId, files });
};
/** A file chooser outside a drop zone: the first visible match. */
const setVisibleFiles = async (selector, files) => {
  const { result: { root } } = await send("DOM.getDocument", { depth: 0 });
  const { result: { nodeIds } } = await send("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
  let nodeId = 0;
  for (const id of nodeIds ?? []) {
    const { result } = await send("DOM.resolveNode", { nodeId: id });
    const shown = await send("Runtime.callFunctionOn", { objectId: result.object.objectId, functionDeclaration: "function () { return this.checkVisibility(); }", returnByValue: true });
    if (shown.result?.result?.value) { nodeId = id; break; }
  }
  if (!nodeId) throw new Error(`missing ${selector}`);
  await send("DOM.setFileInputFiles", { nodeId, files });
};
/** A ZIP of stored (uncompressed) entries: a small OSV archive for the advisory upload (ADR-074). */
const storedZip = (entries) => {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name);
    const d = Buffer.from(data);
    const crc = crc32(d);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(d.length, 18); local.writeUInt32LE(d.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(d.length, 20); central.writeUInt32LE(d.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, d);
    centrals.push(central, n);
    offset += 30 + n.length + d.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
};
const FENCE = "\`\`\`";
const clickText = (text) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error(${JSON.stringify(`no button ${text}`)}); b.click(); return true; })()`);

function totp(secretB32, offset = 0) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secretB32.replace(/[\s=]/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const step = (s) => console.log(`✓ ${s}`);
let pagesSiteUrl = null; // Phase 15: the ADMIN's site, refused to the DEVELOPER later
let siteRepoPath = null; // Phase 16: the DEVELOPER cannot open its editor either
let pagesPreviewUrl = null;
let searchRepo = null; // Phase 17: the ADMIN's search repository, hidden from the DEVELOPER
const mailpit = process.env.UI_SMOKE_MAILPIT;
if (!mailpit) {
  console.error("UI_SMOKE_MAILPIT=<Mailpit web URL> is required (Phase 9 e-mail steps)");
  process.exit(2);
}
/** The newest e-mail to `to` after `since` (Mailpit API), polled; returns its subject and text body. */
const mailTo = async (to, since, what) => {
  // the API's sender runs every 15 s (SEND_INTERVAL_MS): an e-mail queued just after a run waits a
  // whole interval, so 15 s here raced it (Phase 18 dev run: queued 18:00:40.9, sent 18:00:55.9)
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const list = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`).then((r) => r.json());
    const m = list.messages?.find((x) => Date.parse(x.Created) >= since);
    if (m) {
      const full = await fetch(`${mailpit}/api/v1/message/${m.ID}`).then((r) => r.json());
      return { subject: m.Subject, text: full.Text, html: full.HTML };
    }
    await sleep(300);
  }
  throw new Error(`no e-mail to ${to}: ${what}`);
};
const linkIn = (text) => {
  const m = /https?:\/\/\S+\/setup-password#token=[A-Za-z0-9_-]+/.exec(text);
  if (!m) throw new Error(`no setup-password link in the e-mail: ${text.slice(0, 200)}`);
  return m[0];
};
const shotsDir = process.env.UI_SMOKE_SHOTS;
/** Screenshot of the current page in both colour schemes, only when UI_SMOKE_SHOTS is set; `full` = the whole page. */
const shot = async (name, full = false) => {
  if (!shotsDir) return;
  for (const scheme of ["light", "dark"]) {
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(150);
    const res = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: full });
    writeFileSync(join(shotsDir, `${name}-${scheme}.png`), Buffer.from(res.result.data, "base64"));
  }
  await send("Emulation.setEmulatedMedia", { features: [] });
};
try {
  await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");

  // 1. Unauthenticated access to a protected page redirects to /login?next=...
  await go(`${base}/settings/security`);
  await waitFor(`location.pathname === '/login' && location.search.includes('next=')`, "redirect to login");
  step("protected page → /login?next=/settings/security");

  // 2. Wrong password shows a generic error and clears the field.
  await fill('input[name="login"]', adminName);
  await fill('input[name="password"]', "yanlis parola denemesi");
  await submit("Giriş");
  await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('hatalı')`, "invalid credentials message");
  if (await evaluate(`document.querySelector('input[name="password"]').value`) !== "") throw new Error("password not cleared");
  step("wrong password → generic error, password field cleared");

  // 3. ADMIN login. MFA off (MFA_ENABLED=false, the default, ADR-061): straight in with the password.
  //    MFA on: mandatory enrollment.
  await fill('input[name="password"]', password);
  await submit("Giriş");
  // Step 1 asked for /settings/security: the login goes back there (or to enrollment when MFA is on).
  await waitFor(`location.pathname === '/mfa-setup' || location.pathname === '/settings/security'`, "enrollment or the requested page");
  if (await evaluate(`location.pathname === '/settings/security'`)) {
    await go(`${base}/settings/security`);
    await waitFor(`!!document.querySelector('form[aria-label="Parola değiştir"]')`, "security settings");
    if (await evaluate(`document.body.innerText.includes('İki adımlı doğrulama')`)) throw new Error("MFA card shown while MFA is off");
    if (await evaluate(`!!document.querySelector('form[aria-label="Parola değiştir"] input[name="code"]')`)) throw new Error("password change asks for a code while MFA is off");
    await go(`${base}/mfa-setup`);
    await waitFor(`location.pathname === '/settings/security'`, "mfa-setup redirected");
    step("MFA off (ADR-061): ADMIN signs in with the password alone; no MFA card or code field; /mfa-setup redirects");
  } else {
    await waitFor(`document.body.innerText.includes('zorunludur')`, "mandatory notice");
    // Other pages are not reachable in MFA_ENROLLMENT.
    await go(`${base}/admin/users`);
    await waitFor(`location.pathname === '/mfa-setup'`, "enrollment gate");
    step("ADMIN login → MFA_ENROLLMENT, /admin/users redirected to /mfa-setup");

    await waitFor(`!!document.querySelector('form[aria-label="Parola doğrulama"]')`, "password form");
    await fill('input[name="password"]', password);
    await submit("Parola doğrulama");
    const secret = (await waitFor(`document.querySelector('[data-testid=totp-secret]')?.textContent`, "totp secret")).replace(/\s/g, "");
    const qr = await evaluate(`(() => { const i = document.querySelector('img[alt*="QR"]'); return i && i.complete && i.naturalWidth > 0 && i.src.startsWith('data:image/png'); })()`);
    if (!qr) throw new Error("QR image not rendered (CSP img-src?)");
    await fill('input[name="code"]', "000000");
    await submit("Kod doğrulama");
    await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('geçersiz')`, "invalid code message");
    await fill('input[name="code"]', totp(secret));
    await submit("Kod doğrulama");
    const codes = await waitFor(`(() => { const l = [...document.querySelectorAll('[data-testid=recovery-codes] li')].map((x) => x.textContent); return l.length ? l : null; })()`, "recovery codes");
    if (codes.length !== 10) throw new Error(`expected 10 recovery codes, got ${codes.length}`);
    if (!(await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Devam et').disabled`))) throw new Error("continue enabled before confirming");
    await evaluate(`document.querySelector('input[type=checkbox]').click()`);
    await clickText("Devam et");
    await waitFor(`location.pathname === '/' && document.body.innerText.includes('Hoş geldiniz')`, "home after enrollment");
    step("QR (data: PNG) rendered, wrong code rejected, TOTP confirmed, 10 recovery codes, session ACTIVE");
  }

  // 4. Admin creates a user in the side panel; the activation link goes by e-mail (ADR-053, ADR-055 §3).
  await go(`${base}/admin/users`);
  await waitFor(`!!document.querySelector('[role=group][aria-label="Duruma göre süz"]') && !!document.querySelector('[data-testid^="user-"]')`, "users list with filters");
  if (await evaluate(`!!document.querySelector('form[aria-label="Kullanıcı oluştur"]')`)) throw new Error("create form open before asking");
  await clickText("Yeni kullanıcı");
  await waitFor(`!!document.querySelector('[role=dialog][aria-modal=true] form[aria-label="Kullanıcı oluştur"]')`, "side panel");
  await waitFor(`!!document.activeElement?.closest('[role=dialog]') && document.activeElement.tagName === 'INPUT'`, "focus in the panel");
  await shot("users-panel");
  const newName = `ui-${Date.now().toString(36)}`;
  const newEmail = `${newName}@example.test`;
  await fill('input[name="username"]', newName);
  await fill('input[name="email"]', newEmail);
  await fill('input[name="displayName"]', "UI Test Kullanıcısı");
  const invitedAt = Date.now() - 1000;
  await submit("Kullanıcı oluştur");
  await waitFor(`document.body.innerText.includes(${JSON.stringify(newEmail)}) && document.body.innerText.includes('gönderildi') && !document.querySelector('[data-testid=one-time-secret]')`, "invitation sent by e-mail, no link on screen");
  const invite = await mailTo(newEmail, invitedAt, "invitation");
  const link = linkIn(invite.text);
  if (invite.html) throw new Error("invitation e-mail has an HTML part");
  if (!(await evaluate(`!document.body.innerText.includes(${JSON.stringify(link.split("#token=")[1])})`))) throw new Error("token on the admin's screen");
  await evaluate(`(() => { const el = document.querySelector('input[aria-label="Kullanıcı ara"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(newName)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(100);
  await evaluate(`document.querySelector('form[role=search]').requestSubmit() ?? true`);
  await waitFor(`!!document.querySelector('[data-testid="user-${newName}"]')`, "new user row");
  await waitFor(`/(^|\\n)1 kullanıcı/.test(document.body.innerText) && document.querySelectorAll('[data-testid^="user-"]').length === 1 && document.querySelector('[data-testid="user-${newName}"]')?.textContent.includes('Davet bekliyor')`, "search narrowed to the new user, state 'Davet bekliyor'");
  await evaluate(`document.querySelector('[role=group][aria-label="Duruma göre süz"] button:nth-child(3)').click() ?? true`);
  await waitFor(`document.querySelector('[role=group][aria-label="Duruma göre süz"] button:nth-child(3)')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('[data-testid="user-${newName}"]')`, "invited filter");
  await shot("users");
  step("ADMIN: users list first, new user in the side panel, invitation by e-mail (Mailpit, text only, link not on screen), 'Davet bekliyor' filter");

  // 4b. ADMIN creates a project (becomes OWNER) and adds the new user as DEVELOPER.
  const projectSlug = `ui-p-${Date.now().toString(36)}`;
  await go(`${base}/projects/new`);
  await waitFor(`!!document.querySelector('form[aria-label="Proje oluştur"]')`, "create project form");
  await fill('input[name="slug"]', projectSlug);
  await fill('input[name="name"]', "UI Test Projesi");
  await submit("Proje oluştur");
  await waitFor(`location.pathname === '/projects/${projectSlug}' && document.body.innerText.includes('Sahip')`, "project page as OWNER");
  await waitFor(`!!document.querySelector('form[aria-label="Üye ekle"]')`, "add member form");
  await fill('form[aria-label="Üye ekle"] input[name="username"]', newName);
  await evaluate(`(() => { const s = document.querySelector('form[aria-label="Üye ekle"] select'); s.value = 'DEVELOPER'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await submit("Üye ekle");
  await waitFor(`!!document.querySelector('[data-testid="member-${newName}"]')?.textContent.includes('Geliştirici')`, "new member row");
  step("ADMIN created a project (OWNER), added the new user as DEVELOPER");

  // 4c. Repository with a README; the description carries an XSS payload into the Markdown.
  const repoSlug = "ui-repo";
  const repoPath = `/${projectSlug}/${repoSlug}`;
  await go(`${base}/repos/new?namespace=${projectSlug}`);
  await waitFor(`document.querySelector('form[aria-label="Repo oluştur"] select[name=namespace]')?.value === ${JSON.stringify(projectSlug)}`, "namespace preselected");
  await fill('input[name="slug"]', repoSlug);
  await fill('input[name="description"]', '<img src=x onerror="window.__xss2=1"> Duman testi');
  // README is on by default (ADR-062).
  if (!(await evaluate(`document.querySelector('input[name=initReadme]').checked`))) throw new Error("README not checked by default");
  await submit("Repo oluştur");
  await waitFor(`location.pathname === ${JSON.stringify(repoPath)}`, "repo page");
  await waitFor(`document.querySelector('section[aria-label=README] h1')?.textContent === ${JSON.stringify(repoSlug)}`, "README rendered");
  await sleep(500);
  if (await evaluate(`window.__xss2 === 1 || !!document.querySelector('section[aria-label=README] img')`)) throw new Error("README raw HTML rendered");
  await evaluate(`[...document.querySelectorAll('a')].find((a) => a.textContent === 'README.md').click() ?? true`);
  await waitFor(`location.pathname === '${repoPath}/blob/main/README.md' && [...document.querySelectorAll('button')].some((b) => b.textContent === 'Kaynak')`, "blob page");
  await clickText("Kaynak");
  await waitFor(`!!document.querySelector('[data-testid=code]')?.textContent.includes('onerror')`, "source view shows the payload as text");
  const raw = await evaluate(`fetch('/raw/${projectSlug}/${repoSlug}/main/README.md').then(async (r) => ({ status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), nosniff: r.headers.get('x-content-type-options'), body: await r.text() }))`);
  if (raw.status !== 200 || !raw.type.startsWith("text/plain") || !/sandbox/.test(raw.csp) || raw.nosniff !== "nosniff" || !raw.body.startsWith(`# ${repoSlug}`)) {
    throw new Error(`raw response: ${JSON.stringify({ ...raw, body: raw.body.slice(0, 40) })}`);
  }
  step("repository created with README (platform commit), README rendered without raw HTML, /raw is text/plain + CSP sandbox + nosniff");

  // 5a. Phase 5: a PAT for Git (repository:write) made in the UI; clone and push through the web origin (Next.js rewrite).
  await go(`${base}/settings/security`);
  await waitFor(`!!document.querySelector('form[aria-label="Token oluştur"]')`, "token form");
  await fill('form[aria-label="Token oluştur"] input[name="name"]', "git-smoke");
  await setSelect('form[aria-label="Token oluştur"] select[name="api"]', "");
  await setSelect('form[aria-label="Token oluştur"] select[name="git"]', "repository:write");
  await submit("Token oluştur");
  const gitToken = await waitFor(`document.querySelector('[data-testid=one-time-secret]')?.textContent`, "git token");
  const gitUrl = `${base}${repoPath}.git`;
  const work = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-git-"));
  try {
    const anonymous = await gitRun(["ls-remote", gitUrl]);
    if (anonymous.code === 0) throw new Error("clone without credentials succeeded");
    const clone = await gitRun(["clone", "-q", gitUrl, join(work, "c")], { token: gitToken });
    if (clone.code !== 0) throw new Error(`clone through the web origin failed: ${clone.out.slice(0, 300)}`);
    const c = join(work, "c");
    // Phase 21 (ADR-073): CODEOWNERS on main: the new DEVELOPER owns the HTML files; a pattern that is
    // not supported and an owner who does not exist
    mkdirSync(join(c, ".tayyar"));
    writeFileSync(join(c, ".tayyar", "CODEOWNERS"), `# Duman kod sahipleri\n*.html @${newName}\n!gizli @kimse\n/docs/ @yok-boyle-biri\n`);
    await gitRun(["add", ".tayyar/CODEOWNERS"], { cwd: c });
    await gitRun(["commit", "-q", "-m", "Kod sahipleri"], { cwd: c });
    const owners = await gitRun(["push", "-q", "origin", "main"], { cwd: c, token: gitToken });
    if (owners.code !== 0) throw new Error(`CODEOWNERS push failed: ${owners.out.slice(0, 300)}`);
    await gitRun(["checkout", "-q", "-b", "feature/smoke"], { cwd: c });
    writeFileSync(join(c, "xss.html"), '<img src=x onerror="window.__xss3=1">\n<script>window.__xss3=1</script>\n');
    await gitRun(["add", "xss.html"], { cwd: c });
    const committed = await gitRun(["commit", "-q", "-m", '<img src=x onerror="window.__xss3=1"> Duman commit'], { cwd: c });
    if (committed.code !== 0) throw new Error(`commit failed: ${committed.out.slice(0, 200)}`);
    const push = await gitRun(["push", "-q", "origin", "feature/smoke", "feature/smoke:refs/heads/silinecek"], { cwd: c, token: gitToken });
    if (push.code !== 0) throw new Error(`push through the web origin failed: ${push.out.slice(0, 300)}`);

    // Phase 13 (ADR-064): a key in a new commit is refused with file:line and a masked value; the marker lets it through.
    const fakeKey = ["AK", "IA", "QW3ERT7YUI2OP4AS"].join(""); // assembled so scanners of this file stay quiet
    await gitRun(["checkout", "-q", "-b", "duman/secret"], { cwd: c });
    writeFileSync(join(c, "config.js"), `export const id = "${fakeKey}";\n`);
    await gitRun(["add", "config.js"], { cwd: c });
    await gitRun(["commit", "-q", "-m", "anahtar"], { cwd: c });
    const leaked = await gitRun(["push", "origin", "duman/secret"], { cwd: c, token: gitToken });
    if (leaked.code === 0 || !leaked.out.includes("config.js:1  AWS erişim anahtarı  AKIA…") || leaked.out.includes(fakeKey)) throw new Error(`secret push: ${leaked.out.slice(0, 400)}`);
    writeFileSync(join(c, "config.js"), `export const id = "${fakeKey}"; // tayyar:allow-secret duman testi\n`);
    await gitRun(["commit", "-q", "-a", "--amend", "-m", "işaretli anahtar"], { cwd: c });
    const marked = await gitRun(["push", "-q", "origin", "duman/secret"], { cwd: c, token: gitToken });
    if (marked.code !== 0) throw new Error(`marked push refused: ${marked.out.slice(0, 300)}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  step("PAT with repository:write made in the UI; anonymous ls-remote refused; clone and push through the web origin (Next.js /…git rewrite); a key in a push is refused with file:line and a masked value, the tayyar:allow-secret marker lets it through");

  // Help: in the main menu; the quick start, one topic per page (clone command with this server's address), search.
  await go(`${base}/help`);
  await waitFor(`document.querySelector('h1')?.textContent === 'Yardım' && document.querySelectorAll('section[aria-labelledby="quick-start-title"] ol a').length === 4`, "help start page");
  if (!(await evaluate(`[...document.querySelectorAll('nav[aria-label="Ana menü"] a')].some((a) => a.getAttribute('href') === '/help')`))) throw new Error("no help link in the main menu");
  const helpTopics = await evaluate(`[...document.querySelectorAll('nav[aria-label="Konular"] a')].map((a) => a.getAttribute('href')).filter((h) => h.length > 1)`);
  if (helpTopics.length < 10) throw new Error(`help lists ${helpTopics.length} topics`);
  await shot("help", true);
  for (const href of helpTopics) {
    await evaluate(`(document.querySelector('nav[aria-label="Konular"] a[href="${href}"]').click(), true)`);
    await waitFor(`location.hash === ${JSON.stringify(href)} && !!document.querySelector('article #${href.slice(1)} .markdown')?.textContent.trim()`, `help topic ${href}`);
  }
  await go(`${base}/help#git`);
  await waitFor(`!!document.querySelector('article')?.textContent.includes(${JSON.stringify(`git clone ${base}/`)})`, "help: clone command");
  await go(`${base}/help#baglan`);
  await waitFor(`!!document.querySelector('article')?.textContent.includes('✓ Bağlandı') && !!document.querySelector('nav[aria-label="Önceki ve sonraki konu"] a[href="#erisim"]')`, "help: connect topic");
  await shot("help-topic", true);
  await fill('input[aria-label="Yardımda ara"]', "CODEOWNERS");
  await waitFor(`[...document.querySelectorAll('section[aria-label="Arama sonuçları"] a')].map((a) => a.getAttribute('href')).join() === '#koruma'`, "help search");
  step("help page in the main menu; quick start with four steps; every topic opens on its own page; the clone command uses this server's address; the connect topic; search finds a topic by its text");

  // 5b. Clone box, branches, history, commit diff (payload as text), compare.
  await go(`${base}${repoPath}`);
  await waitFor(`document.querySelector('input[aria-label="Klonlama adresi"]')?.value.endsWith(${JSON.stringify(`${repoPath}.git`)})`, "clone box");
  await shot("repo");
  await go(`${base}${repoPath}/branches`);
  await waitFor(`!!document.querySelector('[data-testid="branch-feature/smoke"]') && !!document.querySelector('[data-testid="branch-main"]')?.textContent.includes('varsayılan')`, "branch list");
  await shot("branches");
  await go(`${base}${repoPath}/commits/feature/smoke`);
  await waitFor(`[...document.querySelectorAll('ul[aria-label="Commit\\'ler"] a')].some((a) => a.textContent.includes('Duman commit'))`, "history");
  await shot("commits");
  await evaluate(`[...document.querySelectorAll('ul[aria-label="Commit\\'ler"] a')].find((a) => a.textContent.includes('Duman commit')).click() ?? true`);
  await waitFor(`location.pathname.startsWith('${repoPath}/commit/') && !!document.querySelector('[data-testid=diff] tr[data-kind=add]')`, "commit diff");
  await sleep(500);
  if (await evaluate(`window.__xss3 === 1 || !!document.querySelector('main img, main script')`)) throw new Error("commit message or diff rendered as HTML");
  if (!(await evaluate(`document.querySelector('h3').textContent.includes('onerror')`))) throw new Error("commit subject not shown as text");
  await shot("commit");
  await go(`${base}${repoPath}/compare/main...feature/smoke`);
  await waitFor(`document.querySelector('[data-testid=compare-summary]')?.textContent.includes('1 commit ileride')`, "compare");
  await shot("compare");
  step("clone box, branch list (default marked), history, commit page with the diff (payload as text), compare main...feature/smoke");

  // Phase 21: the CODEOWNERS file view names its problems by line: the unsupported pattern and the
  // owner who does not exist; the DEVELOPER on line 2 is fine
  await go(`${base}${repoPath}/blob/main/.tayyar/CODEOWNERS`);
  await waitFor(`(document.querySelector('[data-testid=code-owners-problems]')?.textContent ?? '').includes('Satır 3: Desteklenmeyen desen !gizli') && document.querySelector('[data-testid=code-owners-problems]').textContent.includes('Satır 4: @yok-boyle-biri bu depoda onay veremiyor') && !document.querySelector('[data-testid=code-owners-problems]').textContent.includes('Satır 2')`, "CODEOWNERS problems above the file");
  await shot("codeowners-file");
  step("CODEOWNERS (ADR-073): the file view lists its problems with line numbers above the file");

  // 5a'. Phase 7: protect main in the settings (defaults: pull request, one approval);
  // the branch list marks it and a direct push to main is refused with the rule's message.
  await go(`${base}${repoPath}/settings`);
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Kural ekle')`, "branch protection card");
  await clickText("Kural ekle");
  await waitFor(`!!document.querySelector('form[aria-label="Yeni koruma kuralı"]')`, "rule form");
  await fill('form[aria-label="Yeni koruma kuralı"] input[name="pattern"]', "main");
  await evaluate(`document.querySelector('form[aria-label="Yeni koruma kuralı"] input[name=requireCodeOwnerReview]').click() ?? true`);
  await submit("Yeni koruma kuralı");
  await waitFor(`document.querySelector('[data-testid="rule-main"]')?.textContent.includes('Pull request zorunlu') && document.querySelector('[data-testid="rule-main"]').textContent.includes('Kod sahibi onayı')`, "rule listed");
  await shot("protection", true);
  await go(`${base}${repoPath}/branches`);
  await waitFor(`!!document.querySelector('[data-testid="branch-main"]')?.textContent.includes('korumalı') && !document.querySelector('[data-testid="branch-feature/smoke"]')?.textContent.includes('korumalı')`, "protected label");
  const work2 = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-git-"));
  try {
    const c = join(work2, "c");
    const clone = await gitRun(["clone", "-q", gitUrl, c], { token: gitToken });
    if (clone.code !== 0) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);
    writeFileSync(join(c, "direct.txt"), "direct\n");
    await gitRun(["add", "direct.txt"], { cwd: c });
    await gitRun(["commit", "-q", "-m", "direct"], { cwd: c });
    const push = await gitRun(["push", "origin", "main"], { cwd: c, token: gitToken });
    if (push.code === 0 || !push.out.includes("changes must go through a pull request")) throw new Error(`direct push to protected main: ${push.out.slice(0, 400)}`);
  } finally {
    rmSync(work2, { recursive: true, force: true });
  }
  step("branch protection rule for main made in settings; branch list marks main; direct push refused with the rule's message");

  // Phase 16 (ADR-067): files created, edited, uploaded and deleted in the browser, each one commit.
  {
  // Next.js keeps visited pages hidden in the DOM (cacheComponents, React Activity):
  // the editor steps only look at what is on screen.
  const fillV = (selector, value) => evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length > 0); if (!el) throw new Error('missing ${selector}'); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const clickV = (text) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)} && x.getClientRects().length > 0); if (!b) throw new Error(${JSON.stringify(`no visible button ${text}`)}); b.click(); return true; })()`);
    const web = "duman/secret"; // an unprotected branch pushed above
    const editStart = problems.length;
    const webPath = `${repoPath}/blob/${web}/docs/web.md`;
    const dialogText = () => evaluate(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open]')?.innerText ?? ''`);
    const commitInDialog = async (button) => {
      await clickV("Değişiklikleri kaydet…");
      await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open]')`, "commit dialog");
      await clickV(button);
    };
    // a. a new file in a folder, straight to the branch; a payload in it stays text
    await go(`${base}${repoPath}/new/${web}/docs`);
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('input[aria-label="Dosya yolu"]')?.value === 'docs/'`, "new file page");
    await fillV('input[aria-label="Dosya yolu"]', "docs/web.md");
    await fillV('textarea[aria-label="Dosya içeriği"]', '# Web\n\n<img src=x onerror="window.__xss16=1">\n\nİlk satır\n');
    await clickV("Değişiklikleri kaydet…");
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open] input')?.value === 'web.md oluşturuldu'`, "commit dialog with the default message");
    await shot("commit-dialog");
    await clickV("Değişiklikleri commit et");
    await waitFor(`location.pathname === ${JSON.stringify(webPath)} && document.body.innerText.includes('İlk satır')`, "the new file on its branch");
    await sleep(300);
    if (await evaluate(`window.__xss16 === 1 || !!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('main img')`)) throw new Error("edited Markdown rendered raw HTML");

    // b. edit it; someone pushes the same file meanwhile: refused, nothing overwritten; then saved
    await evaluate(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('a[aria-label="Dosyayı düzenle"]').click() ?? true`);
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('textarea[aria-label="Dosya içeriği"]')?.value.includes('İlk satır')`, "editor with the file");
    await fillV('textarea[aria-label="Dosya içeriği"]', '# Web\n\nİlk satır\nİkinci satır\n');
    await clickV("Değişiklikler");
    await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('[data-testid=diff] tr[data-kind=add]') && !!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('[data-testid=diff] tr[data-kind=delete]')`, "line diff of the edit");
    await shot("editor-diff");
    const work3 = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-git-"));
    try {
      const c = join(work3, "c");
      const clone = await gitRun(["clone", "-q", "-b", web, gitUrl, c], { token: gitToken });
      if (clone.code !== 0) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);
      writeFileSync(join(c, "docs", "web.md"), "# Başkası değiştirdi\n");
      await gitRun(["commit", "-q", "-a", "-m", "eşzamanlı değişiklik"], { cwd: c });
      const pushed = await gitRun(["push", "-q", "origin", web], { cwd: c, token: gitToken });
      if (pushed.code !== 0) throw new Error(`concurrent push failed: ${pushed.out.slice(0, 300)}`);
    } finally {
      rmSync(work3, { recursive: true, force: true });
    }
    await commitInDialog("Değişiklikleri commit et");
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open]')?.innerText.includes('Siz düzenlerken bu dosyalar dalda değişti')`, "concurrent change refused");
    await shot("commit-conflict");
    await clickV("Vazgeç");
    await go(`${base}${webPath}`);
    await waitFor(`document.body.innerText.includes('Başkası değiştirdi')`, "the other change kept");
    await go(`${base}${repoPath}/edit/${web}/docs/web.md`);
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('textarea[aria-label="Dosya içeriği"]')?.value.includes('Başkası değiştirdi')`, "editor reloaded");
    await fillV('textarea[aria-label="Dosya içeriği"]', '# Başkası değiştirdi\n\nİkinci satır\n');
    await commitInDialog("Değişiklikleri commit et");
    await waitFor(`location.pathname === ${JSON.stringify(webPath)} && document.body.innerText.includes('İkinci satır')`, "edit saved after reload");

    // c. upload a binary file into the folder; d. delete it from its page
    const uploadDir = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-upload-"));
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
    try {
      writeFileSync(join(uploadDir, "logo.png"), png);
      await go(`${base}${repoPath}/upload/${web}/docs`);
      await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('[data-testid=drop-zone]')`, "upload page");
      await setFiles('[data-testid=drop-zone] input[type=file]:not([webkitdirectory])', [join(uploadDir, "logo.png")]);
      await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('ul[aria-label="Seçilen dosyalar"]')?.textContent.includes('logo.png')`, "picked file listed");
      await shot("upload");
      await commitInDialog("Değişiklikleri commit et");
      await waitFor(`location.pathname === '${repoPath}/tree/${web}/docs' && !!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('[data-testid="entry-logo.png"]')`, "uploaded file in the folder");
    } finally {
      rmSync(uploadDir, { recursive: true, force: true });
    }
    const rawPng = await evaluate(`fetch('/raw${repoPath}/${web}/docs/logo.png').then(async (r) => [...new Uint8Array(await r.arrayBuffer())].map((b) => b.toString(16).padStart(2, '0')).join(''))`);
    if (rawPng !== png.toString("hex")) throw new Error("uploaded bytes changed");
    await go(`${base}${repoPath}/blob/${web}/docs/logo.png`);
    await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('button[aria-label="Dosyayı sil"]')`, "delete button");
    await evaluate(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('button[aria-label="Dosyayı sil"]').click() ?? true`);
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open] input')?.value === 'logo.png silindi'`, "delete dialog");
    await clickV("Değişiklikleri commit et");
    await waitFor(`location.pathname === '${repoPath}/tree/${web}/docs' && !!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('[data-testid="entry-web.md"]') && !((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('[data-testid="entry-logo.png"]')`, "file deleted");

    // e. a key in an edit is refused with a masked value; the branch does not move
    const fakeKey16 = ["AK", "IA", "QW3ERT7YUI2OP4AS"].join(""); // assembled so scanners of this file stay quiet
    await go(`${base}${repoPath}/new/${web}`);
    await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('input[aria-label="Dosya yolu"]')`, "new file page");
    await fillV('input[aria-label="Dosya yolu"]', "anahtar.js");
    await fillV('textarea[aria-label="Dosya içeriği"]', `export const id = "${fakeKey16}";\n`);
    await commitInDialog("Değişiklikleri commit et");
    await waitFor(`((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open]')?.innerText.includes('gizli bilgi')`, "secret refused");
    const refusal = await dialogText();
    // the key is only in the user's own text box (React mirrors it into the textarea), nowhere else on the page
    const elsewhere = await evaluate(`(() => { const c = document.documentElement.cloneNode(true); c.querySelectorAll('textarea').forEach((t) => t.remove()); return c.outerHTML.includes(${JSON.stringify(fakeKey16.slice(4))}); })()`);
    if (!refusal.includes("anahtar.js:1 · AWS erişim anahtarı · AKIA…") || elsewhere) {
      throw new Error(`secret refusal: ${refusal.slice(0, 300)}`);
    }
    await shot("commit-secret");
    await clickV("Vazgeç");

    // f. protected main: no direct commit; a new branch with a pull request instead
    await go(`${base}${repoPath}/edit/main/README.md`);
    await waitFor(`document.body.innerText.includes('dalı korumalı; değişiklikleriniz yeni bir dala gidecek')`, "protected branch notice");
    await fillV('textarea[aria-label="Dosya içeriği"]', `# ${repoSlug}\n\nTarayıcıdan önerilen düzeltme.\n`);
    await clickV("Değişiklikleri kaydet…");
    await waitFor(`!!((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open] input[type=radio]:disabled') && ((s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0))('dialog[open] input[aria-label="Yeni dal adı"]')?.value.startsWith(${JSON.stringify(`${adminName}-patch-`)})`, "only the new branch option");
    await clickV("Dal oluştur ve PR aç");
    await waitFor(`/^\\/${projectSlug}\\/${repoSlug}\\/pull\\/\\d+$/.test(location.pathname) && document.body.innerText.includes('README.md güncellendi')`, "pull request from the browser edit");
    await shot("edit-pull-request");

    // audit: who, where, which paths; never the contents
    const audit = await evaluate(`fetch('/api/v1/admin/audit-logs?action=repository.file_committed&limit=20').then((r) => r.text())`);
    if (!audit.includes("docs/web.md") || audit.includes("İkinci satır") || audit.includes("Tarayıcıdan önerilen")) throw new Error(`audit of web commits: ${audit.slice(0, 300)}`);
    // expected: the refused commits (409 concurrent change, 422 secret) and Chrome declining the
    // unsaved-changes prompt of a scripted navigation (no user gesture)
    problems.splice(editStart, problems.length - editStart, ...problems.slice(editStart).filter((x) => !/status of (409|422)|beforeunload/.test(x)));
  }
  step("browser edits (ADR-067): new file, line diff, a concurrent push refused without overwriting, upload (bytes intact), delete, a key refused masked, protected main → new branch + pull request; audit has paths, not contents");

  // 5b''. Phase 11: suggested labels, an issue with payloads, labelled and assigned to the new DEVELOPER.
  await go(`${base}${repoPath}/labels`);
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Önerilen etiketleri ekle')`, "labels page for the owner");
  await clickText("Önerilen etiketleri ekle");
  await waitFor(`!!document.querySelector('[data-testid="label-row-hata"]') && !!document.querySelector('[data-testid="label-row-belgeler"]')`, "suggested labels");
  await shot("labels");
  await go(`${base}${repoPath}/issues/new`);
  await waitFor(`!!document.querySelector('form[aria-label="Yeni issue"] input[value="hata"]')`, "new issue form with labels");
  await fill('form[aria-label="Yeni issue"] input[name="title"]', '<img src=x onerror="window.__xss6=1"> Duman issue');
  await fillTextarea('form[aria-label="Yeni issue"] textarea[name="body"]', '## Adımlar\n\n<script>window.__xss6=1</script>\n\n[link](javascript:window.__xss6=1)');
  await evaluate(`document.querySelector('form[aria-label="Yeni issue"] input[value="hata"]').click() ?? true`);
  await submit("Yeni issue");
  await waitFor(`/^\\/${projectSlug}\\/${repoSlug}\\/issues\\/\\d+$/.test(location.pathname) && !!document.querySelector('[data-testid=issue-title]')`, "issue page");
  const issuePath = await evaluate("location.pathname");
  const issueNumber = Number(issuePath.split("/").at(-1));
  await waitFor(`!!document.querySelector('[data-testid=issue-body] h2') && !!document.querySelector('[data-testid=event-labeled]')`, "issue body and label event");
  await sleep(300);
  if (await evaluate(`window.__xss6 === 1 || !!document.querySelector('main img, main script, main a[href^="javascript:"]')`)) throw new Error("issue title or body rendered as HTML");
  if (!(await evaluate(`document.querySelector('[data-testid=issue-title]').textContent.includes('onerror')`))) throw new Error("issue title not shown as text");
  await evaluate(`document.querySelector('section[aria-labelledby=assignees-heading] button').click() ?? true`);
  await waitFor(`!!document.querySelector('form[aria-label="Atanan ekle"] input[name="username"]')`, "assignee form");
  await fill('form[aria-label="Atanan ekle"] input[name="username"]', newName);
  await submit("Atanan ekle");
  await waitFor(`!!document.querySelector('[data-testid="assignee-${newName}"]') && !!document.querySelector('[data-testid=event-assigned]')`, "assignee listed");
  await shot("issue", true);
  await go(`${base}${repoPath}/issues`);
  await waitFor(`!!document.querySelector('[data-testid="issue-${issueNumber}"]')?.textContent.includes('Duman issue') && !!document.querySelector('nav[aria-label="Bu repo"] a[href="${repoPath}/issues"]')?.textContent.includes('1 açık') && !!document.querySelector('section[aria-label="Seçili issue"] [data-testid=issue-title]')?.textContent.includes('Duman issue') && !!document.querySelector('section[aria-label="Seçili issue"] a[href="${issuePath}"]')`, "split view: list, the issue on the right, the menu counter");
  await go(`${base}${repoPath}/issues?labels=belgeler`);
  await waitFor(`document.body.innerText.includes('Filtreye uyan issue yok.')`, "label filter");
  await go(`${base}${repoPath}/issues?labels=hata`);
  await waitFor(`!!document.querySelector('[data-testid="issue-${issueNumber}"]')`, "label filter");
  await shot("issues");
  step("suggested labels added; issue opened with a label (title/body payloads as text), assignee added in the side panel; split view lists it and opens it on the right, label filter, counted in the menu");

  // 5b'''. Phase 19 (ADR-070): a comment naming the DEVELOPER, typed with real keys: "@" + the
  // start of the name opens the suggestions under the caret, Enter inserts the name; the posted
  // comment links it; the DEVELOPER gets an e-mail with the title only, and the bell (7d).
  await go(`${base}${issuePath}`);
  const commentBox = 'form[aria-label="Yorum ekle"] textarea[aria-label=Yorum]';
  const suggestions = '[role=listbox][aria-label="Bahsedilebilecek kişiler"]';
  await waitFor(`!!document.querySelector('${commentBox}')`, "issue comment box");
  await evaluate(`document.querySelector('${commentBox}').focus() ?? true`);
  await send("Input.insertText", { text: `Bakar mısın @${newName.slice(0, 3)}` });
  await waitFor(`[...document.querySelectorAll('${suggestions} [role=option]')].some((o) => o.textContent.includes(${JSON.stringify(newName)}))`, "mention suggestions");
  // placed by CSSOM (allowed by the CSP, unlike a style attribute in the markup); CSP violations are counted at the end
  const placed = await evaluate(`(() => { const a = document.querySelector('${commentBox}').getBoundingClientRect(); const l = document.querySelector('${suggestions}').getBoundingClientRect(); return { ok: l.top > a.top + 4 && l.top < a.bottom + 8 && l.left >= a.left - 1 && l.right <= a.right + 1, a: [a.top, a.bottom, a.left, a.right], l: [l.top, l.bottom, l.left, l.right] }; })()`);
  if (!placed.ok) throw new Error(`suggestions not under the caret inside the field: ${JSON.stringify(placed)}`);
  await shot("mention-suggestions");
  // the DEVELOPER may not be the first option: move down to it
  const optionIndex = await evaluate(`[...document.querySelectorAll('${suggestions} [role=option]')].findIndex((o) => o.textContent.includes(${JSON.stringify(newName)}))`);
  const press = async (key, code, windowsVirtualKeyCode) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
  };
  for (let i = 0; i < optionIndex; i++) await press("ArrowDown", "ArrowDown", 40);
  await press("Enter", "Enter", 13);
  await waitFor(`document.querySelector('${commentBox}').value === ${JSON.stringify(`Bakar mısın @${newName} `)} && !document.querySelector('${suggestions}')`, "name inserted, list closed");
  await send("Input.insertText", { text: 've `@kod` <img src=x onerror="window.__xss19=1">' });
  const mentionedAt = Date.now() - 1000;
  await submit("Yorum ekle");
  await waitFor(`[...document.querySelectorAll('[data-testid=comment] a')].some((a) => a.getAttribute('href') === '/${newName}' && a.textContent === '@${newName}')`, "mention linked in the comment");
  await sleep(300);
  if (await evaluate(`!!window.__xss19 || !!document.querySelector('[data-testid=comment] img') || ![...document.querySelectorAll('[data-testid=comment] code')].some((c) => c.textContent === '@kod')`)) throw new Error("mention comment rendered as HTML or the code span lost");
  await shot("mention-comment");
  // e-mail: who mentioned, the title and the link, no comment text (other mails may come too)
  const mentionMail = await (async () => {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const list = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${newEmail}"`)}`).then((r) => r.json());
      for (const m of list.messages ?? []) {
        if (Date.parse(m.Created) < mentionedAt) continue;
        const full = await fetch(`${mailpit}/api/v1/message/${m.ID}`).then((r) => r.json());
        if (full.Text.includes("sizden bahsetti")) return full;
      }
      await sleep(500);
    }
    throw new Error("no mention e-mail");
  })();
  if (mentionMail.Text.includes("Bakar mısın") || !mentionMail.Text.includes(issuePath)) throw new Error("mention e-mail carries the comment text or lacks the link");
  step("mention (ADR-070): \"@\" + the start of a name lists people under the caret, keys choose, the comment links the name (payload as text, code is not a mention); the e-mail says who mentioned, with the link and no text");

  // 5b'. Phase 6: open a pull request from the compare page (payloads in title and body),
  // request a review from the new DEVELOPER and comment. The reviewer merges it in 7d.
  await go(`${base}${repoPath}/compare/main...feature/smoke`);
  await waitFor(`!!document.querySelector('form[aria-label="Pull request oluştur"]')`, "new pull request form on compare");
  await fill('form[aria-label="Pull request oluştur"] input[name="title"]', '<img src=x onerror="window.__xss4=1"> Duman PR');
  await fillTextarea('form[aria-label="Pull request oluştur"] textarea[name="body"]', `## Özet\n\n<script>window.__xss4=1</script>\n\n[link](javascript:window.__xss4=1)\n\ncloses #${issueNumber}`);
  await submit("Pull request oluştur");
  await waitFor(`/^\\/${projectSlug}\\/${repoSlug}\\/pull\\/\\d+$/.test(location.pathname) && !!document.querySelector('[data-testid=pull-title]')`, "pull request page");
  const pullPath = await evaluate("location.pathname");
  await waitFor(`!!document.querySelector('[data-testid=pull-body] h2') && !!document.querySelector('[data-testid=merge-box]')`, "description and merge box");
  await sleep(300);
  if (await evaluate(`window.__xss4 === 1 || !!document.querySelector('main img, main script, main a[href^="javascript:"]')`)) throw new Error("pull request title or body rendered as HTML");
  if (!(await evaluate(`document.querySelector('[data-testid=pull-title]').textContent.includes('onerror')`))) throw new Error("pull request title not shown as text");
  // Phase 21: the DEVELOPER owns xss.html, so opening the pull request asked them to review (no manual add)
  await waitFor(`document.querySelector('[data-testid="reviewer-${newName}"]')?.textContent.includes('kod sahibi') && document.querySelector('[data-testid=event-code_owners_requested]')?.textContent.includes('kod sahiplerinden inceleme istedi: ${newName}')`, "code owner asked to review on open");
  await fillTextarea('form[aria-label="Yorum ekle"] textarea', "İnceleyebilir misin? **Teşekkürler**");
  await submit("Yorum ekle");
  await waitFor(`[...document.querySelectorAll('[data-testid=comment] strong')].some((s) => s.textContent === 'Teşekkürler')`, "comment rendered as Markdown");
  // Phase 7: the rule holds the merge back (an approval, and the code owner's); the author comments on a line of the changed file.
  await waitFor(`document.querySelector('[data-testid=merge-box]')?.textContent.includes('0/1 onay') && !document.querySelector('form[aria-label=Merge]') && (document.querySelector('[data-testid=code-owner-pending]')?.textContent ?? '').startsWith('Kod sahibi onayı bekleniyor: ${newName} (1 dosya: xss.html')`, "merge blocked by the rule");
  await shot("pull");
  await go(`${base}${pullPath}/files`);
  await waitFor(`!!document.querySelector('button[aria-label="xss.html yeni 1. satıra yorum ekle"]')`, "line comment button");
  await evaluate(`document.querySelector('button[aria-label="xss.html yeni 1. satıra yorum ekle"]').click() ?? true`);
  await waitFor(`!!document.querySelector('form[aria-label="Satır yorumu"] textarea')`, "line comment form");
  await fillTextarea('form[aria-label="Satır yorumu"] textarea', 'Bu satır <img src=x onerror="window.__xss5=1"> **riskli**');
  await submit("Satır yorumu");
  await waitFor(`!!document.querySelector('[data-testid=draft-comment]')`, "draft comment");
  await clickText("İncelemeyi tamamla (1)");
  await waitFor(`!!document.querySelector('form[aria-label="İncelemeyi gönder"]')`, "review form");
  if (!(await evaluate(`document.querySelector('form[aria-label="İncelemeyi gönder"] input[value=approve]').disabled`))) throw new Error("author may pick approve");
  await submit("İncelemeyi gönder");
  await waitFor(`!!document.querySelector('[data-testid=review-thread] [data-testid=line-comment] strong')`, "thread under the line, Markdown rendered");
  await sleep(300);
  if (await evaluate(`window.__xss5 === 1 || !!document.querySelector('main img')`)) throw new Error("line comment rendered as HTML");
  await shot("pull-files", true);
  // Phase 20: a suggestion on a range: "+" on line 1, Shift+"+" on line 2, "Öneri ekle" puts both lines in the block
  await evaluate(`document.querySelector('button[aria-label="xss.html yeni 1. satıra yorum ekle"]').click() ?? true`);
  await waitFor(`!!document.querySelector('form[aria-label="Satır yorumu"] textarea')`, "line comment form for the suggestion");
  await evaluate(`document.querySelector('button[aria-label="xss.html yeni 2. satıra yorum ekle"]').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })) ?? true`);
  await waitFor(`document.querySelector('[data-testid=comment-target]')?.textContent === 'Yeni 1–2. satırlar' && document.querySelectorAll('tr[data-selected]').length === 2`, "range of two lines selected");
  await clickText("Öneri ekle");
  await waitFor(`document.querySelector('form[aria-label="Satır yorumu"] textarea').value === '\\u0060\\u0060\\u0060suggestion\\n<img src=x onerror="window.__xss3=1">\\n<script>window.__xss3=1</script>\\n\\u0060\\u0060\\u0060\\n'`, "the two lines in the suggestion block");
  await fillTextarea('form[aria-label="Satır yorumu"] textarea', `Güvenli hâli:\n${FENCE}suggestion\n<p>güvenli</p>\n<p>iki</p>\n${FENCE}`);
  await submit("Satır yorumu");
  await clickText("İncelemeyi tamamla (1)");
  await waitFor(`!!document.querySelector('form[aria-label="İncelemeyi gönder"]')`, "review form for the suggestion");
  await submit("İncelemeyi gönder");
  await waitFor(`!!document.querySelector('[data-testid=suggestion][data-state=open]')`, "suggestion box under the range");
  await sleep(300);
  if (await evaluate(`window.__xss3 === 1 || !!document.querySelector('main img, main script') || !document.querySelector('[data-testid=suggestion]').textContent.includes('−<img src=x onerror=') || !document.querySelector('[data-testid=suggestion]').textContent.includes('+<p>güvenli</p>')`)) throw new Error("suggestion box not shown as text");
  await shot("suggestion", true);
  step("suggestion (ADR-072): Shift+click selects a range of two lines, \"Öneri ekle\" puts them in a suggestion block; the box shows the replaced lines and the new ones as text");
  await go(`${base}${pullPath}`);
  await waitFor(`!!document.querySelector('[data-testid=review-commented] [data-testid=review-thread]')`, "review with its thread in the timeline");
  await go(`${base}/${projectSlug}/${repoSlug}/pulls`);
  await waitFor(`!!document.querySelector('ul[aria-label="Pull request\\'ler"] li')?.textContent.includes('Duman PR')`, "pull request list");
  await shot("pulls");
  // Phase 11: the issue lists the pull request; one number per repository.
  await go(`${base}${pullPath}`);
  await waitFor(`!!document.querySelector('[data-testid=pull-body] a[href="${issuePath}"]')`, "#N link in the pull request description");
  await evaluate(`document.querySelector('[data-testid=pull-body] a[href="${issuePath}"]').click() ?? true`);
  await waitFor(`location.pathname === ${JSON.stringify(issuePath)} && !!document.querySelector('ul[aria-label="Bağlı pull request\\'ler"] a[href="${pullPath}"]') && !!document.querySelector('[data-testid=event-referenced]')`, "linked pull request on the issue");
  await go(`${base}${repoPath}/issues/${pullPath.split("/").at(-1)}`);
  await waitFor(`location.pathname === ${JSON.stringify(pullPath)}`, "issue URL of a pull request number forwarded");
  await go(`${base}${repoPath}/pull/${issueNumber}`);
  await waitFor(`location.pathname === ${JSON.stringify(issuePath)}`, "pull URL of an issue number forwarded");
  step("pull request opened from compare (title/body payloads as text), reviewer requested, Markdown comment, merge blocked by the rule, line comment review (payload as text), listed");

  // 5c. SSH key: the fingerprint the page shows is the one ssh-keygen prints.
  const keyDir = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-key-"));
  try {
    const keygen = (args) => new Promise((resolve) => { const p = spawn("ssh-keygen", args, { stdio: ["ignore", "pipe", "ignore"], shell: false }); let o = ""; p.stdout.on("data", (d) => (o += d)); p.on("close", () => resolve(o)); });
    await keygen(["-q", "-t", "ed25519", "-N", "", "-C", "smoke", "-f", join(keyDir, "k")]);
    const fingerprint = (await keygen(["-l", "-E", "sha256", "-f", join(keyDir, "k.pub")])).split(" ")[1];
    await go(`${base}/settings/ssh-keys`);
    await waitFor(`!!document.querySelector('form[aria-label="SSH anahtarı ekle"]')`, "ssh key form");
    await fill('form[aria-label="SSH anahtarı ekle"] input[name="title"]', "Duman laptop");
    await fillTextarea('form[aria-label="SSH anahtarı ekle"] textarea[name="key"]', readFileSync(join(keyDir, "k.pub"), "utf8"));
    await submit("SSH anahtarı ekle");
    await waitFor(`[...document.querySelectorAll('code')].some((c) => c.textContent === ${JSON.stringify(fingerprint)})`, "key listed with fingerprint");
    if (process.env.UI_SMOKE_SSH_URL) {
      const sshRepo = `${process.env.UI_SMOKE_SSH_URL}/${projectSlug}/${repoSlug}.git`;
      const c = join(keyDir, "c");
      const clone = await gitRun(["clone", "-q", sshRepo, c], { sshKey: join(keyDir, "k") });
      if (clone.code !== 0) throw new Error(`ssh clone failed: ${clone.out}`);
      const push = await gitRun(["push", "-q", "origin", "HEAD:refs/heads/ssh-duman"], { cwd: c, sshKey: join(keyDir, "k") });
      if (push.code !== 0) throw new Error(`ssh push failed: ${push.out}`);
      const del = await gitRun(["push", "-q", "origin", ":refs/heads/ssh-duman"], { cwd: c, sshKey: join(keyDir, "k") });
      if (del.code !== 0) throw new Error(`ssh branch delete failed: ${del.out}`);
      step("git over SSH with the key from the UI: clone, push a branch, delete it");
    }
  } finally {
    rmSync(keyDir, { recursive: true, force: true });
  }
  step("SSH key added; listed fingerprint equals ssh-keygen -l");

  // 5d. Delete the branch from the branches page (confirm accepted).
  await go(`${base}${repoPath}/branches`);
  await waitFor(`!!document.querySelector('[data-testid="branch-silinecek"]')`, "branch row");
  await evaluate(`document.querySelector('button[aria-label="silinecek dalını sil"]').click() ?? true`);
  await waitFor(`!document.querySelector('[data-testid="branch-silinecek"]') && document.body.innerText.includes('silindi')`, "branch deleted");
  step("branch deleted from the branches page");

  // 5e. Phase 8: annotated tag from the tags page, release with generated notes, archive
  // download, latest release on the home page; the published release's tag cannot be pushed away.
  await go(`${base}${repoPath}/tags`);
  await waitFor(`!!document.querySelector('form[aria-label="Etiket oluştur"]')`, "tag form");
  await fill('form[aria-label="Etiket oluştur"] input[name="name"]', "v0.1.0");
  await fillTextarea('form[aria-label="Etiket oluştur"] textarea[name="message"]', '<img src=x onerror="window.__xss6=1"> İlk tag');
  await submit("Etiket oluştur");
  await waitFor(`document.querySelector('[data-testid="tag-v0.1.0"]')?.textContent.includes('annotated')`, "annotated tag listed");
  if (!(await evaluate(`document.querySelector('[data-testid="tag-v0.1.0"]').textContent.includes('onerror')`))) throw new Error("tag message not shown as text");
  await shot("tags");
  await go(`${base}${repoPath}/releases/new`);
  await waitFor(`!!document.querySelector('form[aria-label="Yeni sürüm"]')`, "release form");
  await fill('form[aria-label="Yeni sürüm"] input[name="tagName"]', "v0.2.0");
  await waitFor(`document.querySelector('form[aria-label="Yeni sürüm"]').textContent.includes('Yeni etiket')`, "new tag hint");
  await fill('form[aria-label="Yeni sürüm"] input[name="title"]', '<img src=x onerror="window.__xss6=1"> Duman sürümü');
  await clickText("Notları oluştur");
  await waitFor(`document.querySelector('form[aria-label="Yeni sürüm"] textarea[name=notes]')?.value.includes('v0.1.0...v0.2.0')`, "generated notes from v0.1.0");
  await shot("release-new");
  await clickText("Sürümü yayınla");
  await waitFor(`location.pathname === '${repoPath}/releases/tag/v0.2.0' && document.querySelector('[data-testid="release-v0.2.0"]')?.textContent.includes('Son sürüm')`, "published release page");
  await sleep(500);
  if (await evaluate(`window.__xss6 === 1 || !!document.querySelector('main img, main script')`)) throw new Error("release title or notes rendered as HTML");
  if (!(await evaluate(`document.querySelector('[data-testid="release-v0.2.0"] h3').textContent.includes('onerror')`))) throw new Error("release title not shown as text");
  await shot("release");
  const zip = await evaluate(`(async () => { const a = [...document.querySelectorAll('[data-testid="release-v0.2.0"] a')].find((x) => x.textContent.includes('Kaynak kod (zip)')); const r = await fetch(a.href); const b = new Uint8Array(await r.arrayBuffer()); return { status: r.status, type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition'), magic: String.fromCharCode(b[0], b[1]) }; })()`);
  if (zip.status !== 200 || zip.type !== "application/zip" || zip.magic !== "PK" || !zip.disposition.startsWith(`attachment; filename="${repoSlug}-v0.2.0.zip"`)) throw new Error(`archive download: ${JSON.stringify(zip)}`);
  await go(`${base}${repoPath}`);
  await waitFor(`document.querySelector('[data-testid=latest-release]')?.textContent.includes('v0.2.0')`, "latest release on the home page");
  if (!(await evaluate(`!!document.querySelector('summary[aria-label="main: klonla veya kodu indir"]') && !!document.querySelector('a[href$="/download?ref=main&format=tar.gz"]')`))) throw new Error("no download menu on the code page");
  await go(`${base}${repoPath}/tags`);
  await waitFor(`!!document.querySelector('[data-testid="tag-v0.2.0"] button[aria-label*="silinemez"]')?.disabled`, "published release tag not deletable in the UI");
  const work3 = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-git-"));
  try {
    await gitRun(["init", "-q", work3]);
    const del = await gitRun(["push", gitUrl, ":refs/tags/v0.2.0"], { cwd: work3, token: gitToken });
    if (del.code === 0 || !del.out.includes("the tag of a published release cannot be deleted")) throw new Error(`release tag delete push: ${del.out.slice(0, 400)}`);
  } finally {
    rmSync(work3, { recursive: true, force: true });
  }
  step("annotated tag made on the tags page (message as text); release v0.2.0 with generated notes published (title as text, latest); zip download; latest on the home page and download menu; its tag refused on push delete");

  // 4d. Settings: a second repository is deleted and restored by the ADMIN with a reason.
  await go(`${base}/repos/new?namespace=${projectSlug}`);
  await waitFor(`!!document.querySelector('form[aria-label="Repo oluştur"]')`, "create form again");
  await fill('input[name="slug"]', "ui-silinecek");
  await evaluate(`document.querySelector('input[name=initReadme]').click() ?? true`); // an empty repository this time
  await submit("Repo oluştur");
  await waitFor(`location.pathname === '/${projectSlug}/ui-silinecek' && document.body.innerText.includes('henüz boş')`, "empty repo page");
  await go(`${base}/${projectSlug}/ui-silinecek/settings`);
  await waitFor(`!!document.querySelector('form[aria-label="Repoyu sil"]')`, "settings page");
  // Delete sits in the closed "Tehlikeli işlemler" section (ADR-062).
  if (await evaluate(`document.getElementById('tehlikeli-bolge').open`)) throw new Error("danger zone open by default");
  await evaluate(`document.querySelector('#tehlikeli-bolge summary').click() ?? true`);
  await fill('form[aria-label="Repoyu sil"] input[name="confirm"]', `${projectSlug}/ui-silinecek`);
  await submit("Repoyu sil");
  await waitFor(`location.pathname === '/repos'`, "back to list after delete");
  await go(`${base}/admin/repos`);
  await waitFor(`!!document.querySelector('[data-testid="deleted-${projectSlug}/ui-silinecek"]')`, "deleted repo listed");
  await evaluate(`document.querySelector('[data-testid="deleted-${projectSlug}/ui-silinecek"] button').click() ?? true`);
  await waitFor(`[...document.querySelectorAll('[role=status] a')].some((a) => a.textContent === '${projectSlug}/ui-silinecek')`, "restored");
  step("repository deleted from settings (typed name), listed in trash, restored by ADMIN with a reason");

  // 4e. Phase 14 (ADR-065): the ADMIN (project OWNER) makes ui-repo a company-wide template;
  // "Bu şablonu kullan" opens the form with it chosen; the copy has the files, one commit, no template flag.
  await go(`${base}${repoPath}/settings`);
  await waitFor(`!!document.querySelector('#sablon input[type=radio]')`, "template card");
  await evaluate(`[...document.querySelectorAll('#sablon label')].find((l) => l.textContent === 'Kurumsal şablon').click() ?? true`);
  await waitFor(`document.body.innerText.includes('Repo kurumsal şablon oldu.')`, "company-wide template saved");
  await go(`${base}${repoPath}`);
  await waitFor(`[...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Bu şablonu kullan') && document.body.innerText.includes('Kurumsal şablon')`, "template label and button");
  await evaluate(`[...document.querySelectorAll('a')].find((a) => a.textContent.trim() === 'Bu şablonu kullan').click() ?? true`);
  await waitFor(`location.pathname === '/repos/new' && document.querySelector('select[name=template]')?.value === ${JSON.stringify(`${projectSlug}/${repoSlug}`)} && !!document.querySelector('[data-testid=template-note]') && !document.querySelector('input[name=initReadme]')`, "template preselected, README option hidden");
  await setSelect('select[name=namespace]', projectSlug);
  await fill('input[name="slug"]', "ui-sablondan");
  await submit("Repo oluştur");
  await waitFor(`location.pathname === '/${projectSlug}/ui-sablondan' && [...document.querySelectorAll('a')].some((a) => a.textContent === 'README.md')`, "repository from the template");
  // cacheComponents keeps the template's page mounted but hidden: only visible links count.
  if (await evaluate(`[...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Bu şablonu kullan' && a.checkVisibility())`)) throw new Error("the copy is marked as a template");
  const copied = await evaluate(`fetch('/api/v1/repos/${projectSlug}/ui-sablondan/commits?ref=main').then((r) => r.json())`);
  if (!Array.isArray(copied.commits) || copied.commits.length !== 1 || copied.commits[0].subject !== "Initial commit" || copied.commits[0].parents.length !== 0) throw new Error(`template copy history: ${JSON.stringify(copied).slice(0, 200)}`);
  step("template (ADR-065): ADMIN marks a company-wide template in settings; label and \"Bu şablonu kullan\" on its page; the form opens with it chosen; the new repository has its files in one commit");

  // 4e'. Phase 17 (ADR-068): code search. A repository in the ADMIN's own namespace (the DEVELOPER
  // cannot read it) holds a made-up word: found from the top bar inside the repository and across
  // repositories with the match marked and a payload as text; the line link marks the line; a new
  // push is searchable within seconds; go to file (`t`) opens a file by its name.
  {
    const searchSlug = `ui-ara-${Date.now().toString(36)}`;
    const searchPath = `/${adminName}/${searchSlug}`;
    const word = `aramaduman${Date.now().toString(36)}`;
    searchRepo = { path: searchPath, word };
    await go(`${base}/repos/new?namespace=${adminName}`);
    await waitFor(`document.querySelector('form[aria-label="Repo oluştur"] select[name=namespace]')?.value === ${JSON.stringify(adminName)}`, "own namespace preselected");
    await fill('input[name="slug"]', searchSlug);
    await submit("Repo oluştur");
    await waitFor(`location.pathname === ${JSON.stringify(searchPath)}`, "search repository");
    const work = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-search-"));
    const pushFile = async (path, content, message) => {
      (await import("node:fs")).mkdirSync(join(work, path, ".."), { recursive: true });
      writeFileSync(join(work, path), content);
      await gitRun(["add", "-A"], { cwd: work });
      const c = await gitRun(["commit", "-q", "-m", message], { cwd: work });
      if (c.code !== 0) throw new Error(`commit: ${c.out.slice(0, 200)}`);
      const p = await gitRun(["push", "-q", "origin", "main"], { cwd: work, token: gitToken });
      if (p.code !== 0) throw new Error(`push: ${p.out.slice(0, 300)}`);
    };
    // polled once a second: the index job runs every few seconds
    const indexed = (q, what) =>
      waitFor(`new Promise((r) => setTimeout(r, 1000)).then(() => fetch('/api/v1/repos${searchPath}/search/code?q=${encodeURIComponent(q)}')).then((r) => r.json()).then((b) => b.total > 0)`, what, 60000);
    try {
      const cl = await gitRun(["clone", "-q", `${base}${searchPath}.git`, work], { token: gitToken });
      if (cl.code !== 0) throw new Error(`search clone: ${cl.out.slice(0, 200)}`);
      await pushFile("src/hooks/useOturum.ts", `// oturum kancası\nexport function useOturum() {\n  return "${word}";\n  // <img src=x onerror="window.__xss17=1">\n}\n`, "Oturum kancası");
      await indexed(word, "first push indexed");

      // narrow screen (the default headless window is under 768 px): `/` opens the search page in the repository
      await go(`${base}${searchPath}`);
      await waitFor(`!!document.querySelector('a[aria-label="Kod ara"]')?.checkVisibility()`, "search icon on a narrow screen");
      await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })) || true`);
      await waitFor(`location.pathname === '/search' && new URLSearchParams(location.search).get('repo') === ${JSON.stringify(searchPath.slice(1))}`, "`/` opens the search page");

      // desktop width: the top bar box; `/` focuses it; inside the repository "bu repoda" comes first
      await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await go(`${base}${searchPath}`);
      await waitFor(`!!document.querySelector('input[role=combobox][placeholder="Bu repoda ara"]')?.checkVisibility()`, "search box in the repository");
      await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true })) || true`);
      await waitFor(`document.activeElement?.getAttribute('placeholder') === 'Bu repoda ara'`, "`/` focuses the box");
      await fill('input[role=combobox][placeholder="Bu repoda ara"]', word);
      await waitFor(`[...document.querySelectorAll('[role=option]')].map((o) => o.textContent).join('|').startsWith(${JSON.stringify(`${word} — bu repoda|${word} — tüm repolar`)})`, "scope options");
      await shot("search-box");
      await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) || true`);
      await waitFor(`location.pathname === '/search' && new URLSearchParams(location.search).get('repo') === ${JSON.stringify(searchPath.slice(1))} && document.body.innerText.includes('1 sonuç') && [...document.querySelectorAll('section[aria-label=Sonuçlar] mark')].some((m) => m.textContent === ${JSON.stringify(word)})`, "results in the repository");
      if (await evaluate(`!!document.querySelector('section[aria-label=Sonuçlar] img') || !!window.__xss17 || !document.querySelector('section[aria-label=Sonuçlar]').textContent.includes('<img src=x')`)) throw new Error("search result payload not shown as text");
      await shot("search-results");

      // across repositories, with the filters on the left
      await go(`${base}/search?q=${encodeURIComponent(word)}`);
      await waitFor(`[...document.querySelectorAll('aside[aria-label=Filtreler] a')].some((a) => a.textContent.includes(${JSON.stringify(searchPath.slice(1))})) && [...document.querySelectorAll('aside[aria-label=Filtreler] a')].some((a) => a.textContent.includes('TypeScript'))`, "global results with filters");

      // the line link opens the file at the line, marked
      await evaluate(`[...document.querySelectorAll('section[aria-label=Sonuçlar] a')].find((a) => a.getAttribute('aria-label')?.endsWith('satır 3')).click() ?? true`);
      await waitFor(`location.pathname === ${JSON.stringify(`${searchPath}/blob/main/src/hooks/useOturum.ts`)} && location.hash === '#L3' && !!document.querySelector('tr#L3') && getComputedStyle(document.querySelector('tr#L3')).backgroundColor !== getComputedStyle(document.querySelector('tr#L2')).backgroundColor`, "line marked");
      await shot("search-line");

      // a push is searchable within seconds; the old content is gone
      const word2 = `${word}iki`;
      await pushFile("src/hooks/useOturum.ts", `export function useOturum() {\n  return "${word2}";\n}\n`, "Kanca değişti");
      await indexed(word2, "second push indexed");
      const old = await evaluate(`fetch('/api/v1/search/code?q=${encodeURIComponent(`"${word}"`)}+case:yes').then((r) => r.json()).then((b) => b.files.filter((f) => f.groups.some((g) => g.lines.some((l) => l.text.includes('"${word}"')))).length)`);
      if (old !== 0) throw new Error(`old content still found: ${old}`);

      // go to file: `t` on the code page
      await go(`${base}${searchPath}`);
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Dosyaya git' && b.checkVisibility())`, "go to file button");
      await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true })) || true`);
      await waitFor(`!!document.querySelector('dialog[open] input[aria-label="Dosya adı"]')`, "go to file dialog");
      await evaluate(`(() => { const el = document.querySelector('dialog[open] input[aria-label="Dosya adı"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'oturum'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await waitFor(`[...document.querySelectorAll('dialog[open] [role=option]')].map((o) => o.textContent).join('|') === 'src/hooks/useOturum.ts'`, "file matched");
      await shot("go-to-file");
      await evaluate(`document.querySelector('dialog[open] input[aria-label="Dosya adı"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) || true`);
      await waitFor(`location.pathname === ${JSON.stringify(`${searchPath}/blob/main/src/hooks/useOturum.ts`)}`, "file opened");

      // admin overview: the index card
      await go(`${base}/admin`);
      await waitFor(`!!document.querySelector('section[aria-label="Kod araması"]')?.textContent.includes('Dizinli repo') && [...document.querySelectorAll('section[aria-label="Kod araması"] button')].some((b) => b.textContent.trim() === 'Dizini yeniden kur')`, "code search card");
    } finally {
      await send("Emulation.clearDeviceMetricsOverride", {});
      rmSync(work, { recursive: true, force: true });
    }
  }
  step("code search (ADR-068): narrow screen `/` opens the search page; `/` box in the repository (bu repoda / tüm repolar), results marked with the payload as text, filters across repositories, the line link marks the line, a push is searchable within seconds and the old content is gone, go to file (`t`), admin index card");

  // 4e'''. Phase 22 (ADR-074): dependency alerts. ADMIN uploads a small OSV archive on the admin
  // overview (an advisory whose summary is a payload); a repository whose package-lock.json has
  // the affected version gets a critical alert after the push, the tab counts it, the bell says so;
  // ADMIN (the owner) dismisses it with a reason and a note and reopens it; the summary lists it.
  {
    const tag = Date.now().toString(36);
    const pkg = `duman-paket-${tag}`;
    const advisory = `GHSA-duman-${tag}`;
    const secSlug = `ui-guvenlik-${tag}`;
    const secPath = `/${adminName}/${secSlug}`;
    const work = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-sec-"));
    try {
      const zipPath = join(work, "all.zip");
      writeFileSync(zipPath, storedZip([
        { name: `${advisory}.json`, data: JSON.stringify({ id: advisory, aliases: [`CVE-2026-${tag}`], modified: "2026-12-01T00:00:00Z", summary: `Duman açığı <img src=x onerror="window.__xss22=1">`, database_specific: { severity: "CRITICAL" }, affected: [{ package: { ecosystem: "npm", name: pkg }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }] }] }) },
      ]));
      await go(`${base}/admin`);
      await waitFor(`!!document.querySelector('section[aria-label="Güvenlik açığı veritabanı"] form[aria-label="Arşiv yükle"]')`, "advisory card");
      await setSelect('section[aria-label="Güvenlik açığı veritabanı"] select', "npm");
      await setVisibleFiles('section[aria-label="Güvenlik açığı veritabanı"] input[type=file]', [zipPath]);
      await waitFor(`!document.querySelector('section[aria-label="Güvenlik açığı veritabanı"] form[aria-label="Arşiv yükle"] button[type=submit]').disabled`, "file chosen");
      await submit("Arşiv yükle");
      await waitFor(`document.querySelector('section[aria-label="Güvenlik açığı veritabanı"]')?.textContent.includes('arka planda sürüyor')`, "upload accepted");
      await waitFor(`new Promise((r) => setTimeout(r, 1000)).then(() => fetch('/api/v1/admin/security/advisories')).then((r) => r.json()).then((s) => !s.busy && s.sources.find((x) => x.ecosystem === 'npm').advisoryCount === 1 && s.sources.find((x) => x.ecosystem === 'npm').source === 'upload')`, "archive imported", 60000);
      await shot("advisory-card");

      await go(`${base}/repos/new?namespace=${adminName}`);
      await waitFor(`document.querySelector('form[aria-label="Repo oluştur"] select[name=namespace]')?.value === ${JSON.stringify(adminName)}`, "own namespace preselected");
      await fill('input[name="slug"]', secSlug);
      await submit("Repo oluştur");
      await waitFor(`location.pathname === ${JSON.stringify(secPath)}`, "security repository");
      const clone = join(work, "repo");
      const cl = await gitRun(["clone", "-q", `${base}${secPath}.git`, clone], { token: gitToken });
      if (cl.code !== 0) throw new Error(`security clone: ${cl.out.slice(0, 200)}`);
      writeFileSync(join(clone, "package-lock.json"), JSON.stringify({ name: "site", lockfileVersion: 3, packages: { "": { name: "site" }, [`node_modules/${pkg}`]: { version: "1.4.0" } } }, null, 2));
      await gitRun(["add", "-A"], { cwd: clone });
      const c = await gitRun(["commit", "-q", "-m", "Bağımlılıklar"], { cwd: clone });
      if (c.code !== 0) throw new Error(`commit: ${c.out.slice(0, 200)}`);
      const p = await gitRun(["push", "-q", "origin", "main"], { cwd: clone, token: gitToken });
      if (p.code !== 0) throw new Error(`push: ${p.out.slice(0, 300)}`);
      // the scan job runs every few seconds
      await waitFor(`new Promise((r) => setTimeout(r, 1000)).then(() => fetch('/api/v1/repos${secPath}/security/alerts')).then((r) => r.json()).then((b) => b.items.length === 1)`, "alert opened after the push", 60000);

      await go(`${base}${secPath}/security`);
      await waitFor(`[...document.querySelectorAll('ul[aria-label=Uyarılar] li')].some((li) => li.checkVisibility() && li.textContent.includes(${JSON.stringify(pkg)}) && li.textContent.includes('Kritik') && li.textContent.includes('1.4.0') && li.textContent.includes('2.0.0') && li.textContent.includes('onerror'))`, "alert row with the payload as text");
      if (await evaluate(`window.__xss22 === 1 || !!document.querySelector('ul[aria-label=Uyarılar] img')`)) throw new Error("advisory summary rendered as HTML");
      const osvLink = await evaluate(`document.querySelector('ul[aria-label=Uyarılar] a[href^="https://osv.dev/vulnerability/"]')?.getAttribute('href')`);
      if (osvLink !== `https://osv.dev/vulnerability/${advisory}`) throw new Error(`osv link: ${osvLink}`);
      await waitFor(`[...document.querySelectorAll('a')].some((a) => a.checkVisibility() && a.textContent.includes('Güvenlik') && a.textContent.includes('1'))`, "tab counter");
      const notes = await evaluate(`fetch('/api/v1/notifications?filter=all').then((r) => r.json()).then((b) => b.items.filter((n) => n.type === 'repository.security_alert' && n.repository === ${JSON.stringify(secPath.slice(1))}).length)`);
      if (notes !== 1) throw new Error(`security notifications: ${notes}`);
      await shot("security-tab", true);

      await evaluate(`[...document.querySelectorAll('ul[aria-label=Uyarılar] button')].find((b) => b.checkVisibility() && b.textContent.trim() === "Kapat").click() ?? true`);
      await waitFor(`!!document.querySelector('form[aria-label$="uyarısını kapat"]')`, "dismiss form");
      await setSelect('form[aria-label$="uyarısını kapat"] select', "risk_accepted");
      await fillTextarea('form[aria-label$="uyarısını kapat"] textarea', "Yalnızca iç ağda; <b>not metin</b>");
      await evaluate(`document.querySelector('form[aria-label$="uyarısını kapat"]').requestSubmit() ?? true`);
      await waitFor(`document.body.innerText.includes('Açık uyarı yok.')`, "dismissed");
      await evaluate(`[...document.querySelectorAll('[aria-label="Duruma göre süz"] button')].find((b) => b.checkVisibility() && b.textContent.startsWith('Kapatıldı')).click() ?? true`);
      await waitFor(`[...document.querySelectorAll('ul[aria-label=Uyarılar] li')].some((li) => li.checkVisibility() && li.textContent.includes('Risk kabul edildi') && li.textContent.includes('<b>not metin</b>'))`, "dismissed with reason and note as text");
      await evaluate(`[...document.querySelectorAll('ul[aria-label=Uyarılar] button')].find((b) => b.checkVisibility() && b.textContent.trim() === "Yeniden aç").click() ?? true`);
      await waitFor(`fetch('/api/v1/repos${secPath}/security/alerts').then((r) => r.json()).then((b) => b.counts.open === 1 && b.counts.dismissed === 0)`, "reopened");
      const audit = await evaluate(`fetch('/api/v1/admin/audit-logs?action=security_alert.&limit=20').then((r) => r.text())`);
      if (!audit.includes("security_alert.dismissed") || !audit.includes("risk_accepted") || !audit.includes("security_alert.reopened") || audit.includes("not metin")) throw new Error(`security audit: ${audit.slice(0, 300)}`);

      await go(`${base}/admin`);
      await waitFor(`[...document.querySelectorAll('section[aria-label="Bağımlılık uyarıları"] a')].some((a) => a.getAttribute('href') === ${JSON.stringify(`${secPath}/security`)})`, "summary card lists the repository");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  step("dependency alerts (ADR-074): ADMIN uploaded an OSV archive on the overview card; a push with an affected package-lock.json opened a critical alert (summary payload as text, osv.dev link), tab counter and bell; dismissed with a reason and a note (not audited), reopened; the summary card lists the repository");

  // 4e''. Phase 18 (ADR-069): blame of the search repository's file. After the two pushes its
  // first and last lines are from "Oturum kancası", the middle one from "Kanca değişti"; the
  // blame before that change has the payload line, shown as text.
  if (searchRepo) {
    const file = `${searchRepo.path}/blob/main/src/hooks/useOturum.ts`;
    const blamePath = `${searchRepo.path}/blame/main/src/hooks/useOturum.ts`;
    try {
      await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await go(`${base}${file}`);
      await waitFor(`!!document.querySelector('[data-testid=view-switch] a[aria-current=page]') && document.querySelector('[data-testid=view-switch] a[aria-current=page]').textContent === 'Kod'`, "Kod | Blame switch");
      await evaluate(`[...document.querySelectorAll('[data-testid=view-switch] a')].find((a) => a.textContent === 'Blame').click() ?? true`);
      await waitFor(`location.pathname === ${JSON.stringify(blamePath)} && document.querySelectorAll('[data-testid=blame] tbody').length === 3`, "blame blocks");
      const blocks = await evaluate(`[...document.querySelectorAll('[data-testid=blame] tbody')].map((b) => [b.dataset.commit, b.querySelectorAll('tr').length, b.querySelector('td a[title]')?.textContent, !!b.querySelector('a[aria-label$="öncesindeki blame"]')])`);
      const [b1, b2, b3] = blocks;
      if (b1[0] !== b3[0] || b1[0] === b2[0] || b2[2] !== "Kanca değişti" || b1[2] !== "Oturum kancası" || b1[3] || !b2[3]) throw new Error(`blame blocks: ${JSON.stringify(blocks)}`);
      const tones = await evaluate(`[...document.querySelectorAll('[data-testid=blame] [data-tone]')].map((t) => getComputedStyle(t).backgroundColor)`);
      if (tones[0] !== tones[2]) throw new Error(`age stripe: ${JSON.stringify(tones)}`);
      await shot("blame");

      // the blame before "Kanca değişti": the payload line is text, the line is marked
      await evaluate(`document.querySelectorAll('[data-testid=blame] tbody')[1].querySelector('a[aria-label$="öncesindeki blame"]').click() ?? true`);
      await waitFor(`location.pathname.startsWith(${JSON.stringify(`${searchRepo.path}/blame/`)}) && location.pathname.endsWith('/src/hooks/useOturum.ts') && /^#L\\d+$/.test(location.hash) && !!document.querySelector('[data-testid=blame] tr[aria-current=location]')`, "previous blame, line marked");
      if (await evaluate(`!!document.querySelector('[data-testid=blame] img') || !!window.__xss17 || !document.querySelector('[data-testid=blame]').textContent.includes('<img src=x')`)) throw new Error("blame payload not shown as text");
      if ((await evaluate(`document.querySelectorAll('[data-testid=blame] tbody').length`)) !== 1) throw new Error("first version: one block");
      if (await evaluate(`!!document.querySelector('[data-testid=blame] a[aria-label$="öncesindeki blame"]')`)) throw new Error("first commit has a previous link");

      // narrow screen: the page itself does not scroll sideways
      await send("Emulation.clearDeviceMetricsOverride", {});
      await go(`${base}${blamePath}#L2`);
      await waitFor(`!!document.querySelector('[data-testid=blame] tr#L2[aria-current=location]')`, "narrow blame");
      if (await evaluate(`document.documentElement.scrollWidth > window.innerWidth`)) throw new Error("blame overflows a narrow screen");
      await shot("blame-narrow");
    } finally {
      await send("Emulation.clearDeviceMetricsOverride", {});
    }
    step("blame (ADR-069): Kod | Blame switch, three blocks from two commits with subjects and age stripe, the blame before a change at its line with the payload as text, no link before the first commit, #L mark, narrow screen");
  }


  // 4f. Phase 15 (ADR-066): Pages. Skipped when the API has no PAGES_DOMAIN. A repository in the
  // ADMIN's own namespace (the DEVELOPER cannot read it): a branch folder goes live within a
  // minute; the site asks the app for a one-time code and sets its own cookie; the site cannot
  // log the app out; rollback; a pull request preview above the checks.
  const siteSlug = `ui-site-${Date.now().toString(36)}`;
  const sitePath = `/${adminName}/${siteSlug}`;
  siteRepoPath = sitePath;
  await go(`${base}/repos/new?namespace=${adminName}`);
  await waitFor(`document.querySelector('form[aria-label="Repo oluştur"] select[name=namespace]')?.value === ${JSON.stringify(adminName)}`, "own namespace preselected");
  await fill('input[name="slug"]', siteSlug);
  await submit("Repo oluştur");
  await waitFor(`location.pathname === ${JSON.stringify(sitePath)}`, "site repository");
  await go(`${base}${sitePath}/settings#pages`);
  await waitFor(`!!document.querySelector('#pages section')?.textContent.match(/Pages'i aç|yapılandırılmamış/)`, "Pages card");
  if (await evaluate(`document.querySelector('#pages').textContent.includes('yapılandırılmamış')`)) {
    console.log("- Pages: PAGES_DOMAIN not set on the API, steps skipped");
  } else {
    const siteWork = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-site-"));
    const siteGit = `${base}${sitePath}.git`;
    const page = (text) => `<!doctype html><html lang="tr"><title>Duman sitesi</title><link rel="stylesheet" href="stil.css"><h1 id="surum">${text}</h1></html>\n`;
    const sitePush = async (text, ref, message) => {
      (await import("node:fs")).mkdirSync(join(siteWork, "site"), { recursive: true });
      writeFileSync(join(siteWork, "site/index.html"), page(text));
      writeFileSync(join(siteWork, "site/stil.css"), "h1 { color: #b8121b; }\n");
      await gitRun(["add", "-A"], { cwd: siteWork });
      const c = await gitRun(["commit", "-q", "-m", message], { cwd: siteWork });
      if (c.code !== 0) throw new Error(`commit: ${c.out.slice(0, 200)}`);
      const p = await gitRun(["push", "-q", "origin", ref], { cwd: siteWork, token: gitToken });
      if (p.code !== 0) throw new Error(`push ${ref}: ${p.out.slice(0, 300)}`);
      return (await gitRun(["rev-parse", "HEAD"], { cwd: siteWork })).out.trim();
    };
    const pagesInfo = () => evaluate(`fetch('/api/v1/repos${sitePath}/pages').then((r) => r.json())`);
    try {
      const cl = await gitRun(["clone", "-q", siteGit, siteWork], { token: gitToken });
      if (cl.code !== 0) throw new Error(`site clone: ${cl.out.slice(0, 200)}`);
      const sha1 = await sitePush("Sürüm 1", "main", "Site: sürüm 1");

      await go(`${base}${sitePath}/settings#pages`);
      await waitFor(`!!document.querySelector('form[aria-label="Pages ayarları"]')`, "Pages form");
      await fill('form[aria-label="Pages ayarları"] input[name="folder"]', "/site");
      const enabledAt = Date.now();
      await submit("Pages ayarları");
      await waitFor(`document.body.innerText.includes('Pages açıldı')`, "Pages turned on");
      await waitFor(`[...document.querySelectorAll('#pages a')].some((a) => a.textContent.includes('Siteyi aç'))`, "first build live (O1: within a minute)", 60000);
      const liveAfter = Date.now() - enabledAt;
      const info1 = await pagesInfo();
      if (info1.site.live.sha !== sha1 || info1.site.visibility !== "repository") throw new Error(`live build: ${JSON.stringify(info1.site).slice(0, 300)}`);
      pagesSiteUrl = info1.site.url;
      await shot("pages-settings");
      await go(`${base}${sitePath}`);
      await waitFor(`!!document.querySelector('header a[href=${JSON.stringify(pagesSiteUrl)}]')`, "repository header links the site");

      // The site: no login of its own yet → app /pages-auth → code → site cookie → the page.
      await go(`${pagesSiteUrl}`);
      await waitFor(`location.origin === ${JSON.stringify(new URL(pagesSiteUrl).origin)} && document.getElementById('surum')?.textContent === 'Sürüm 1'`, "site opened after the login hand-off", 15000);
      if (await evaluate(`location.search.includes('code=') || document.cookie !== ''`)) throw new Error("code left in the address bar or a cookie readable from the site");
      if (!(await evaluate(`getComputedStyle(document.getElementById('surum')).color === 'rgb(184, 18, 27)'`))) throw new Error("site stylesheet not applied");
      const headers = await evaluate(`fetch(location.href).then((r) => ({ csp: r.headers.get('content-security-policy'), robots: r.headers.get('x-robots-tag'), cache: r.headers.get('cache-control') }))`);
      if (!/frame-ancestors 'self'/.test(headers.csp ?? "") || !/noindex/.test(headers.robots ?? "") || !/private/.test(headers.cache ?? "")) throw new Error(`site headers: ${JSON.stringify(headers)}`);
      // O4 (in part; dev shares the localhost site): the site's script cannot read the app API
      // and cannot change state there (Origin check); the app session survives a logout attempt.
      const crossStart = problems.length;
      const read = await evaluate(`fetch(${JSON.stringify(`${base}/api/v1/user`)}, { credentials: 'include' }).then((r) => 'read ' + r.status, () => 'blocked')`);
      if (read !== "blocked") throw new Error(`site read the app API: ${read}`);
      await evaluate(`fetch(${JSON.stringify(`${base}/api/v1/auth/logout`)}, { method: 'POST', credentials: 'include', mode: 'no-cors' }).then(() => true, () => true)`);
      // the refusals above show up in the console: expected, not failures
      await sleep(300);
      problems.splice(crossStart, problems.length - crossStart, ...problems.slice(crossStart).filter((x) => !/CORS policy|ERR_FAILED|ERR_BLOCKED_BY_RESPONSE/.test(x)));
      await go(`${pagesSiteUrl}eksik-sayfa`);
      await waitFor(`document.body.innerText.includes('bulunamadı') || document.title.includes('404')`, "missing page 404");
      await go(`${base}/settings/security`);
      await waitFor(`location.pathname === '/settings/security' && !!document.querySelector('form[aria-label="Token oluştur"]')`, "app session survived the site's logout attempt");

      // A new commit goes live; the older build is put back from the list.
      const sha2 = await sitePush("Sürüm 2", "main", "Site: sürüm 2");
      for (let i = 0; i < 60 && (await pagesInfo()).site.live?.sha !== sha2; i++) await sleep(1000);
      await go(`${pagesSiteUrl}`);
      await waitFor(`document.getElementById('surum')?.textContent === 'Sürüm 2'`, "push updated the site");
      await go(`${base}${sitePath}/settings#pages`);
      await waitFor(`[...document.querySelectorAll('#pages button')].some((b) => b.textContent.trim() === 'Bu sürümü yayınla')`, "older build offered");
      await clickText("Bu sürümü yayınla");
      await waitFor(`document.body.innerText.includes(${JSON.stringify(`${sha1.slice(0, 7)} yayında.`)})`, "rolled back");
      await go(`${pagesSiteUrl}`);
      await waitFor(`document.getElementById('surum')?.textContent === 'Sürüm 1'`, "site shows the older build");

      // A pull request preview above the checks and the merge box.
      await gitRun(["checkout", "-q", "-b", "onizleme"], { cwd: siteWork });
      await sitePush("Sürüm 3 (önizleme)", "onizleme", "Site: önizleme");
      await go(`${base}${sitePath}/compare/main...onizleme`);
      await waitFor(`!!document.querySelector('form[aria-label="Pull request oluştur"]')`, "compare form");
      await fill('form[aria-label="Pull request oluştur"] input[name="title"]', "Site önizlemesi");
      await submit("Pull request oluştur");
      await waitFor(`/\\/pull\\/\\d+$/.test(location.pathname)`, "pull request page");
      await waitFor(`[...document.querySelectorAll('section[aria-label="Önizleme"] a')].some((a) => a.textContent.includes('Önizlemeyi aç'))`, "preview ready on the pull request (O2)", 60000);
      if (!(await evaluate(`(() => { const p = document.querySelector('section[aria-label="Önizleme"]'), m = document.querySelector('[data-testid=merge-box]'); return !!(p && m && (p.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)); })()`))) throw new Error("preview box is not above the merge box");
      pagesPreviewUrl = await evaluate(`[...document.querySelectorAll('section[aria-label="Önizleme"] a')].find((a) => a.textContent.includes('Önizlemeyi aç')).href`);
      await shot("pages-preview");
      await go(pagesPreviewUrl);
      await waitFor(`document.getElementById('surum')?.textContent === 'Sürüm 3 (önizleme)'`, "preview site opened", 15000);
      // O5: another site's script cannot read this one (separate origins, no CORS).
      const crossStart2 = problems.length;
      const cross = await evaluate(`fetch(${JSON.stringify(pagesSiteUrl)}, { credentials: 'include' }).then((r) => 'read ' + r.status, () => 'blocked')`);
      if (cross !== "blocked") throw new Error(`the preview read the main site: ${cross}`);
      await sleep(300);
      problems.splice(crossStart2, problems.length - crossStart2, ...problems.slice(crossStart2).filter((x) => !/CORS policy|ERR_FAILED|ERR_BLOCKED_BY_RESPONSE/.test(x)));
      step(`Pages (ADR-066): turned on in settings, first build live in ${Math.round(liveAfter / 1000)} s, header link; site opened through the one-time code (no code in the URL, no readable cookie, CSP/noindex/private), the site could not read the app API or log it out; push updated it, rollback from the list; pull request preview above the merge box opened, and its script could not read the main site`);
    } finally {
      rmSync(siteWork, { recursive: true, force: true });
    }
  }

  // 4d. Phase 9: admin overview, audit filter, export and chain check.
  await go(`${base}/admin`);
  await waitFor(`!!document.querySelector('dl[aria-label=Sayılar]') && ['Git depolama', 'Yedek', 'Depo tutarlılık kontrolü', 'Denetim kayıtları', 'E-posta'].every((t) => !!document.querySelector('section[aria-label="' + t + '"]'))`, "overview cards");
  // On = the SMTP server is listed (the badge may say "n hata" after failures).
  if (!(await evaluate(`document.querySelector('section[aria-label="E-posta"]').textContent.includes('Sunucu')`))) throw new Error("overview: e-mail not shown as on");
  // Phase 10: the alert section is there (open or "Açık alarm yok").
  await waitFor(`!!document.querySelector('section[aria-label="Alarmlar"] h2')`, "alerts section");
  if (!(await evaluate(`[...document.querySelectorAll('nav a')].some((a) => a.textContent.trim() === 'Denetim kayıtları')`))) throw new Error("admin pages not in the left menu");
  await shot("admin-overview");
  await go(`${base}/admin/audit`);
  await waitFor(`!!document.querySelector('form[aria-label="Audit filtresi"]')`, "audit page");
  await fill('form[aria-label="Audit filtresi"] input[name="action"]', "user.");
  await fill('form[aria-label="Audit filtresi"] input[name="actor"]', adminName);
  await submit("Audit filtresi");
  await waitFor(`(() => { const rows = [...document.querySelectorAll('li details summary code')].map((c) => c.textContent); return rows.length > 0 && rows.every((a) => a.startsWith('user.')); })()`, "filtered audit rows");
  await evaluate(`document.querySelector('li details summary').click() ?? true`);
  await waitFor(`!!document.querySelector('li details[open] pre')`, "audit detail");
  const exported = await evaluate(`(async () => { const a = [...document.querySelectorAll('a[download]')].find((x) => x.textContent.includes('CSV')); const r = await fetch(a.href); const t = await r.text(); return { status: r.status, type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition'), head: t.split('\\n')[0], rows: t.trim().split('\\n').length, href: a.getAttribute('href') }; })()`);
  if (exported.status !== 200 || !exported.type.startsWith("text/csv") || !exported.disposition?.startsWith("attachment") || exported.rows < 2 || !exported.href.includes("action=user.")) throw new Error(`audit export: ${JSON.stringify(exported)}`);
  await go(`${base}/admin/audit`);
  await waitFor(`!!document.querySelector('form[aria-label="Audit filtresi"]')`, "audit page again");
  await fill('form[aria-label="Audit filtresi"] input[name="action"]', "audit.");
  await submit("Audit filtresi");
  await waitFor(`[...document.querySelectorAll('li details summary code')].some((c) => c.textContent.startsWith('audit.export'))`, "export recorded in the audit log");
  await clickText("Şimdi doğrula");
  await waitFor(`/Temiz|Sorun bulundu/.test(document.body.innerText) && !document.body.innerText.includes('Doğrulanıyor')`, "chain verified");
  await shot("audit", true);
  step(`admin overview cards (e-mail on), admin pages in the left menu; audit filtered by action group and actor, detail opened, CSV export (${exported.rows - 1} rows, attachment) recorded as audit.export, chain verified`);

  // 4e. Phase 12 (UI_SMOKE_CI=1, needs a runner connected to the API): a small web site
  // with .tayyar/ci.yml. Push → run → log with the secret masked and colours; a required
  // check blocks a failing pull request until a fixing push passes, then it merges.
  if (process.env.UI_SMOKE_CI === "1") {
    const secretValue = `gizli-${Date.now()}`;
    const ciSlug = `ci-site-${Date.now().toString(36)}`; // a fresh one per run
    const ciRepo = `/${adminName}/${ciSlug}`;
    await go(`${base}/admin/ci`);
    await waitFor(`!!document.querySelector('section[aria-label="Çalıştırıcılar"]')?.textContent.includes('Çevrimiçi')`, "runner online", 30000);
    await shot("admin-ci", true);
    await go(`${base}/repos/new`);
    await waitFor(`!!document.querySelector('form[aria-label="Repo oluştur"]')`, "new repo form");
    await fill('input[name="slug"]', ciSlug);
    await evaluate(`document.querySelector('input[name=initReadme]').click() ?? true`); // empty: the test pushes its own main
    await submit("Repo oluştur");
    await waitFor(`location.pathname === ${JSON.stringify(ciRepo)}`, "ci repo page");
    await go(`${base}${ciRepo}/ci`);
    await waitFor(`!!document.querySelector('section[aria-label="CI kurulumu"]')?.textContent.includes('npm ci')`, "suggested configuration");
    await shot("ci-empty", true);
    await go(`${base}${ciRepo}/settings`);
    await waitFor(`!!document.querySelector('form[aria-label="Secret ekle"]')`, "secret form");
    await fill('form[aria-label="Secret ekle"] input[name="name"]', "SITE_TOKEN");
    await fillTextarea('form[aria-label="Secret ekle"] textarea[name="value"]', secretValue);
    await submit("Secret ekle");
    await waitFor(`document.body.innerText.includes('SITE_TOKEN eklendi.')`, "secret saved");
    if (await evaluate(`document.body.innerText.includes(${JSON.stringify(secretValue)})`)) throw new Error("secret value shown after saving");

    const config = (testCmd) => [
      "on: [push, pull_request]",
      "jobs:",
      "  build:",
      "    image: node:20",
      "    timeout: 10",
      "    steps:",
      "      - name: Kaynak",
      "        run: ls",
      "      - name: Secret",
      '        run: echo "token=$SITE_TOKEN"',
      "      - name: Test",
      `        run: ${testCmd}`,
      "",
    ].join("\n");
    const test = "import { readFileSync } from 'node:fs';\nconst html = readFileSync('index.html', 'utf8');\nif (!/<title>.+<\\/title>/.test(html)) { console.log('\\x1b[31m✗ <title> eksik\\x1b[0m'); process.exit(1); }\nconsole.log('\\x1b[32m✓ başlık var\\x1b[0m');\n";
    const ciWork = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-ci-"));
    const ciGit = `${base}${ciRepo}.git`;
    const commitPush = async (files, message, ref) => {
      for (const [f, content] of Object.entries(files)) {
        if (f.includes("/")) (await import("node:fs")).mkdirSync(join(ciWork, f.slice(0, f.lastIndexOf("/"))), { recursive: true });
        writeFileSync(join(ciWork, f), content);
      }
      await gitRun(["add", "-A"], { cwd: ciWork });
      const c = await gitRun(["commit", "-q", "-m", message], { cwd: ciWork });
      if (c.code !== 0) throw new Error(`commit: ${c.out.slice(0, 200)}`);
      const p = await gitRun(["push", "-q", ciGit, ref], { cwd: ciWork, token: gitToken });
      if (p.code !== 0) throw new Error(`push ${ref}: ${p.out.slice(0, 300)}`);
    };
    const latestRun = () => evaluate(`fetch('/api/v1/repos${ciRepo}/ci/runs').then((r) => r.json()).then((l) => l.items[0]?.number ?? 0)`);
    try {
      await gitRun(["init", "-q"], { cwd: ciWork });
      await commitPush({ "index.html": "<!doctype html><title>Tayyar site</title><h1>Merhaba</h1>\n", "test.mjs": test, ".tayyar/ci.yml": config("node test.mjs") }, "Site ve CI", "HEAD:main");
      await go(`${base}${ciRepo}/ci`);
      await waitFor(`!!document.querySelector('ul[aria-label="Çalıştırmalar"] li')?.textContent.includes('Başarılı')`, "first run succeeded", 120000);
      await shot("ci-runs");
      const first = await latestRun();
      await go(`${base}${ciRepo}/ci/runs/${first}`);
      await waitFor(`!!document.querySelector('nav[aria-label="İşler"]') && ['Kaynak', 'Secret', 'Test'].every((n) => [...document.querySelectorAll('section[aria-label="İş: build"] h4 button')].some((b) => b.textContent.includes(n)))`, "run page with steps");
      for (const name of ["Secret", "Test"]) await evaluate(`[...document.querySelectorAll('section[aria-label="İş: build"] h4 button')].find((b) => b.textContent.includes(${JSON.stringify(name)})).click() ?? true`);
      await waitFor(`document.querySelector('section[aria-label="İş: build"]').innerText.includes('token=***') && !!document.querySelector('section[aria-label="İş: build"] ol span.text-success')`, "masked secret and coloured log");
      if (await evaluate(`document.body.innerText.includes(${JSON.stringify(secretValue)})`)) throw new Error("secret value in the log");
      await shot("ci-run-success", true);
      await go(`${base}${ciRepo}/commits`);
      await waitFor(`!!document.querySelector('ul[aria-label="Commit\\'ler"] [title="CI: başarılı"]')`, "status icon in the commit list");
      step("CI: runner online in admin; suggested configuration; secret saved write-only; push → run succeeded; log has the secret masked and ANSI colours as classes; commit list icon");

      await go(`${base}${ciRepo}/settings`);
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Kural ekle')`, "protection card");
      await clickText("Kural ekle");
      await waitFor(`!!document.querySelector('form[aria-label="Yeni koruma kuralı"]')`, "rule form");
      await fill('form[aria-label="Yeni koruma kuralı"] input[name="pattern"]', "main");
      await fill('form[aria-label="Yeni koruma kuralı"] input[name="requiredApprovals"]', "0");
      await fill('form[aria-label="Yeni koruma kuralı"] input[name="requiredStatusChecks"]', "ci/build");
      await submit("Yeni koruma kuralı");
      await waitFor(`document.querySelector('[data-testid="rule-main"]')?.textContent.includes('ci/build')`, "rule with required check");

      await gitRun(["checkout", "-q", "-b", "bozuk"], { cwd: ciWork });
      await commitPush({ "index.html": "<!doctype html><h1>Başlıksız</h1>\n" }, "Başlığı kaldır", "bozuk");
      const pr = await evaluate(`(async () => { const s = await (await fetch('/api/v1/auth/session')).json(); const r = await fetch('/api/v1/repos${ciRepo}/pulls', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrfToken }, body: JSON.stringify({ title: 'Başlığı kaldır', source: 'bozuk', target: 'main' }) }); return (await r.json()).number; })()`);
      await go(`${base}${ciRepo}/pull/${pr}`);
      await waitFor(`!!document.querySelector('section[aria-label="Kontroller"]')?.textContent.includes('Başarısız')`, "failing check on the pull request", 120000);
      await waitFor(`!!document.querySelector('ul[aria-label="Merge gereksinimleri"]')?.textContent.includes('Kontrol ci/build: başarısız')`, "merge requirement lists the check");
      if (await evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === "Pull request'i merge et" && !b.disabled)`)) throw new Error("merge offered with a failing required check");
      await shot("ci-pull-blocked", true);
      const failed = await latestRun();
      await go(`${base}${ciRepo}/ci/runs/${failed}`);
      await waitFor(`(() => { const b = [...document.querySelectorAll('section[aria-label="İş: build"] h4 button')].find((x) => x.textContent.includes('Test')); return b?.getAttribute('aria-expanded') === 'true' && b.textContent.includes('çıkış kodu 1') && !!document.querySelector('section[aria-label="İş: build"] ol span.text-danger'); })()`, "failed step open with its exit code and red line");
      await shot("ci-run-failure", true);
      await go(`${base}/notifications`);
      await waitFor(`[...document.querySelectorAll('ul[aria-label=Bildirimler] a')].some((a) => a.getAttribute('href') === ${JSON.stringify(`${ciRepo}/ci/runs/${failed}`)})`, "CI failure notification");
      step("CI: required check ci/build in the protection rule; failing push → PR checks failing, merge blocked; run page opens the failed step (exit code, red line); failure notification");

      await commitPush({ "index.html": "<!doctype html><title>Tayyar site</title><h1>Merhaba</h1>\n" }, "Başlığı geri koy", "bozuk");
      await go(`${base}${ciRepo}/pull/${pr}`);
      await waitFor(`!!document.querySelector('section[aria-label="Kontroller"]')?.textContent.includes('Tüm kontroller geçti')`, "checks pass after the fix", 120000);
      await go(`${base}${ciRepo}/pull/${pr}`);
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === "Pull request'i merge et" && !b.disabled)`, "merge offered");
      await clickText("Pull request'i merge et");
      await waitFor(`document.querySelector('[data-testid=merge-status]')?.textContent.includes('merge edildi')`, "merged after the checks passed");
      step("CI: fixing push → checks pass → merged");

      // Phase 15 (ADR-066): a CI-built site. Pages from "CI build çıktısı"; the job copies the
      // site into dist and names it in pages:; the run page notes the upload; the site opens.
      // main is protected by now: the site comes from its own branch, "yayin".
      if (pagesSiteUrl) {
        const fetched = await gitRun(["fetch", "-q", ciGit, "main"], { cwd: ciWork, token: gitToken });
        if (fetched.code !== 0) throw new Error(`fetch main: ${fetched.out.slice(0, 200)}`);
        await gitRun(["checkout", "-q", "-B", "yayin", "FETCH_HEAD"], { cwd: ciWork });
        const branchPush = await gitRun(["push", "-q", ciGit, "HEAD:refs/heads/yayin"], { cwd: ciWork, token: gitToken });
        if (branchPush.code !== 0) throw new Error(`push yayin: ${branchPush.out.slice(0, 200)}`);
        await go(`${base}${ciRepo}/settings#pages`);
        await waitFor(`!!document.querySelector('form[aria-label="Pages ayarları"] option[value="yayin"]')`, "Pages form with the branch (CI repo)");
        await evaluate(`[...document.querySelectorAll('#pages label')].find((l) => l.textContent === 'CI build çıktısı').click() ?? true`);
        await waitFor(`!document.querySelector('form[aria-label="Pages ayarları"] input[name="folder"]')`, "folder hidden for CI");
        await setSelect('form[aria-label="Pages ayarları"] select[name="branch"]', "yayin");
        await submit("Pages ayarları");
        await waitFor(`document.body.innerText.includes('Pages açıldı')`, "CI Pages turned on");
        const ciPages = config("node test.mjs").replace("    steps:\n", "    pages:\n      path: dist\n    steps:\n") + "      - name: Build\n        run: mkdir -p dist && cp index.html dist/\n";
        const before = await latestRun();
        await commitPush({ ".tayyar/ci.yml": ciPages, "index.html": "<!doctype html><title>Tayyar site</title><h1>CI ile yayında</h1>\n" }, "Pages: CI çıktısı", "HEAD:refs/heads/yayin");
        let ciInfo = null;
        for (let i = 0; i < 150; i++) {
          ciInfo = await evaluate(`fetch('/api/v1/repos${ciRepo}/pages').then((r) => r.json())`);
          if (ciInfo.site?.live) break;
          await sleep(1000);
        }
        if (!ciInfo?.site?.live || ciInfo.site.live.source !== "ci") throw new Error(`CI site not live: ${JSON.stringify(ciInfo).slice(0, 400)}`);
        const runNo = await latestRun();
        if (runNo <= before) throw new Error("no CI run for the Pages push");
        await go(`${base}${ciRepo}/ci/runs/${runNo}`);
        await waitFor(`[...document.querySelectorAll('section')].some((x) => x.textContent.includes("Pages'e yüklendi"))`, "run page notes the Pages upload", 20000);
        await go(ciInfo.site.url);
        await waitFor(`document.querySelector('h1')?.textContent === 'CI ile yayında'`, "CI-built site opened", 15000);
        step("Pages (ADR-066): CI source; the job's pages: dist output went live, the run page notes the upload, the site opened");
        await go(`${base}/`); // back to the app
        await waitFor(`!!document.querySelector('main')`, "app again");
      }
    } finally {
      rmSync(ciWork, { recursive: true, force: true });
    }
  }

  // Repository home (ADR-079): contributors and languages in the right column.
  // (the search repository holds source files; data and prose alone show no language bar)
  await go(`${base}${searchRepo.path}`);
  await waitFor(`!!document.querySelector('section[aria-label="Katkıda bulunanlar"] li') && document.querySelectorAll('section[aria-label="Diller"] [data-testid="language-bar"] rect').length > 0`, "contributors and languages");
  if (!(await evaluate(`[...document.querySelectorAll('section[aria-label="Diller"] rect')].every((r) => /^#[0-9a-f]{6}$/.test(r.getAttribute('fill')))`))) throw new Error("language colours are not SVG fills");
  await shot("repo-insights");
  step("repository home (ADR-079): contributors (count and avatars) and the language bar in the right column");

  // ADMIN sets a password and deletes a user (ADR-077); the row menu is not cut off by the table.
  const goneName = `sil-${Date.now().toString(36)}`;
  const goneStatus = await evaluate(`fetch('/api/v1/auth/session').then((r) => r.json()).then((s) => fetch('/api/v1/admin/users', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrfToken }, body: JSON.stringify({ username: ${JSON.stringify(goneName)}, email: ${JSON.stringify(`${goneName}@example.test`)}, displayName: 'Silinecek Kullanıcı', delivery: 'link' }) })).then((r) => r.status)`);
  if (goneStatus !== 201) throw new Error(`throwaway user: ${goneStatus}`);
  const openUserMenu = async (item) => {
    await evaluate(`(() => { const d = document.querySelector('[data-testid="user-${goneName}"] details'); d.querySelector('summary').click(); return true; })()`);
    await waitFor(`(() => { const d = document.querySelector('[data-testid="user-${goneName}"] details'); if (!d?.open) return false; const r = d.querySelector(':scope > div').getBoundingClientRect(); const last = [...d.querySelectorAll('button')].pop().getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && d.querySelector(':scope > div').contains(document.elementFromPoint(last.left + last.width / 2, last.top + last.height / 2)); })()`, "row menu fully visible and clickable");
    await evaluate(`(() => { const d = document.querySelector('[data-testid="user-${goneName}"] details'); [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(item)}).click(); return true; })()`);
  };
  await go(`${base}/admin/users`);
  await waitFor(`!!document.querySelector('[data-testid="user-${goneName}"]')`, "throwaway user listed");
  await evaluate(`(document.querySelector('[data-testid="user-${goneName}"]').scrollIntoView({ block: 'end' }), true)`);
  await openUserMenu("Şifre belirle");
  await waitFor(`!!document.querySelector('form[aria-label="Şifre belirle"]')`, "set password panel");
  await fill('form[aria-label="Şifre belirle"] input[name="password"]', "kisa");
  await fill('form[aria-label="Şifre belirle"] input[name="repeat"]', "kisa");
  await waitFor(`document.querySelector('[data-testid="password-problems"]')?.textContent.includes('en az 6') && [...document.querySelectorAll('form[aria-label="Şifre belirle"] button')].find((b) => b.textContent.trim() === 'Şifreyi belirle').disabled`, "short password refused in the panel");
  await fill('form[aria-label="Şifre belirle"] input[name="password"]', "123456");
  await waitFor(`document.querySelector('[data-testid="password-problems"]')?.textContent.includes('yaygın')`, "common short password refused in the panel");
  await shot("user-set-password");
  const setTo = `duman-${Date.now().toString(36)}-parola`;
  await fill('form[aria-label="Şifre belirle"] input[name="password"]', setTo);
  await fill('form[aria-label="Şifre belirle"] input[name="repeat"]', setTo);
  await submit("Şifre belirle");
  await waitFor(`document.body.innerText.includes(${JSON.stringify(`${goneName} için şifre belirlendi`)}) && !document.querySelector('form[aria-label="Şifre belirle"]')`, "password set");
  await waitFor(`document.querySelector('[data-testid="user-${goneName}"]')?.textContent.includes('Aktif')`, "invited user became active");
  await openUserMenu("Kullanıcıyı sil");
  await waitFor(`[...document.querySelectorAll('form[aria-label="Kullanıcıyı sil"] button')].find((b) => b.textContent.trim() === 'Kullanıcıyı sil')?.disabled === true`, "delete waits for the user name");
  await fill('form[aria-label="Kullanıcıyı sil"] input[name="confirm"]', goneName);
  await shot("user-delete");
  await submit("Kullanıcıyı sil");
  await waitFor(`document.body.innerText.includes(${JSON.stringify(`${goneName} tamamen silindi`)}) && !document.querySelector('[data-testid="user-${goneName}"]')`, "user removed");
  step("ADMIN (ADR-077): row menu fully visible; password set in the side panel (short and common ones refused, invited user becomes active); user deleted after typing the name, gone from the list");

  // "Bilgisayarını bağla" (ADR-080): the command from the page, run by a real sh; git then needs no password.
  await go(`${base}/settings/security`);
  await waitFor(`!!document.querySelector('#bilgisayar button')`, "connect card");
  await evaluate(`([...document.querySelectorAll('#bilgisayar button')].find((b) => b.textContent.trim() === 'Bilgisayarını bağla').click(), true)`);
  await waitFor(`/^curl -fsSL \\S+\\/api\\/v1\\/connect\\/[A-Za-z0-9_-]{24} \\| sh$/.test(document.querySelector('input[aria-label="Bağlama komutu"]')?.value ?? '')`, "connect command");
  const connectCommand = await evaluate(`document.querySelector('input[aria-label="Bağlama komutu"]').value`);
  await shot("connect-computer");
  const linkHome = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-link-"));
  try {
    // A helper is already chosen, so nothing touches the real keychain; curl and git trust the staging CA.
    writeFileSync(join(linkHome, ".gitconfig"), "[credential]\n\thelper = store\n");
    const linkEnv = { PATH: process.env.PATH, HOME: linkHome, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "en_US.UTF-8", ...(process.env.UI_SMOKE_CA ? { CURL_CA_BUNDLE: process.env.UI_SMOKE_CA, GIT_SSL_CAINFO: process.env.UI_SMOKE_CA } : {}) };
    const run = (file, args, cwd) => new Promise((resolve) => {
      const child = spawn(file, args, { cwd, env: linkEnv, stdio: ["ignore", "pipe", "pipe"], shell: false });
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      child.on("close", (code) => resolve({ code, out }));
    });
    // The command is our own page's output (checked above against its exact shape); sh runs it as a person would paste it.
    const linked = await run("/bin/sh", ["-c", connectCommand]);
    if (linked.code !== 0 || !linked.out.includes(`✓ Bağlandı`) || !linked.out.includes(`(${adminName})`) || /tyrp_/.test(linked.out)) throw new Error(`connect script: ${linked.out.slice(0, 400)}`);
    const cloned = await run("git", ["clone", "-q", `${base}${repoPath}.git`, join(linkHome, "klon")]);
    if (cloned.code !== 0) throw new Error(`clone after connect: ${cloned.out.slice(0, 300)}`);
    const identity = await run("git", ["config", "--global", "user.email"]);
    const accountEmail = await evaluate(`fetch('/api/v1/auth/session').then((r) => r.json()).then((s) => s.user.email)`);
    if (identity.out.trim() !== accountEmail) throw new Error(`git identity: ${identity.out.trim()}`);
    const again = await run("/bin/sh", ["-c", connectCommand]);
    if (again.code === 0 || !again.out.includes("Kod geçersiz")) throw new Error(`connect code worked twice: ${again.out.slice(0, 200)}`);
  } finally {
    rmSync(linkHome, { recursive: true, force: true });
  }
  await go(`${base}/settings/security`);
  await waitFor(`document.body.innerText.includes('Bilgisayar: ')`, "linked computer in the token list");
  const unlinked = await evaluate(`(async () => { const s = await (await fetch('/api/v1/auth/session')).json(); const list = await (await fetch('/api/v1/auth/tokens')).json(); const mine = (list.items ?? list).filter((t) => t.name.startsWith('Bilgisayar: ')); for (const t of mine) await fetch('/api/v1/auth/tokens/' + t.id, { method: 'DELETE', headers: { 'X-CSRF-Token': s.csrfToken } }); return mine.length; })()`);
  if (unlinked < 1) throw new Error("no token of the linked computer to revoke");
  step("connect a computer (ADR-080): one-line command on the security page, run by sh: git identity from the account, clone without a password, the code works once, the computer is listed and its access revoked");

  // "Sunucu bağla" (ADR-082): the command from repository settings, run by a real sh as on a server;
  // the files arrive in the folder, the page shows the deployment, a deploy token cannot push.
  await go(`${base}${searchRepo.path}/settings`);
  await waitFor(`!!document.querySelector('form[aria-label="Sunucu bağla"] select[name="branch"]')`, "servers section");
  const deployHome = mkdtempSync(join(tmpdir(), "tayyar-ui-smoke-deploy-"));
  try {
    const deployDir = join(deployHome, "www", "site");
    await fill('form[aria-label="Sunucu bağla"] input[name="directory"]', "www/site");
    await submit("Sunucu bağla");
    await waitFor(`document.querySelector('#sunucular [role=alert]')?.textContent.includes('Tam yol')`, "relative folder refused");
    await fill('form[aria-label="Sunucu bağla"] input[name="directory"]', deployDir);
    await fill('form[aria-label="Sunucu bağla"] input[name="command"]', "echo tamam > yayin.txt");
    await submit("Sunucu bağla");
    await waitFor(`/^curl -fsSL \\S+\\/api\\/v1\\/deploy\\/connect\\/[A-Za-z0-9_-]{24} \\| sh$/.test([...document.querySelectorAll('#sunucular input[readonly]')].map((i) => i.value).find((v) => v.startsWith('curl')) ?? '')`, "server command");
    const serverCommand = await evaluate(`[...document.querySelectorAll('#sunucular input[readonly]')].map((i) => i.value).find((v) => v.startsWith('curl'))`);
    await shot("deploy-connect");
    const serverEnv = { PATH: process.env.PATH, HOME: deployHome, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "en_US.UTF-8", TAYYAR_DEPLOY_NO_CRON: "1", ...(process.env.UI_SMOKE_CA ? { CURL_CA_BUNDLE: process.env.UI_SMOKE_CA, GIT_SSL_CAINFO: process.env.UI_SMOKE_CA } : {}) };
    const serverRun = (file, args) => new Promise((resolve) => {
      const child = spawn(file, args, { env: serverEnv, stdio: ["ignore", "pipe", "pipe"], shell: false });
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      child.on("close", (code) => resolve({ code, out }));
    });
    // Our own page's output (shape checked above), run as a person would paste it on the server.
    const installed = await serverRun("/bin/sh", ["-c", serverCommand]);
    if (installed.code !== 0 || !installed.out.includes("✓ Sunucu bağlandı") || /tyrd_/.test(installed.out)) throw new Error(`server install: ${installed.out.slice(0, 500)}`);
    if (readFileSync(join(deployDir, "yayin.txt"), "utf8").trim() !== "tamam") throw new Error("the command did not run in the folder");
    if (!readFileSync(join(deployDir, "src/hooks/useOturum.ts"), "utf8").includes("useOturum")) throw new Error("repository files not in the folder");
    const leaked = await serverRun("/bin/sh", ["-c", `test ! -e '${deployDir}/.git'`]);
    if (leaked.code !== 0) throw new Error(".git in the served folder");
    await clickText("Listeyi yenile");
    await waitFor(`(() => { const row = document.querySelector('[data-testid^="deploy-target-"]'); return !!row && row.textContent.includes('Başarılı') && row.textContent.includes('bağlı'); })()`, "deployment shown as successful");
    await shot("deploy-target");
    // (the confirmation dialog is accepted by the script's dialog handler)
    await evaluate(`([...document.querySelectorAll('[data-testid^="deploy-target-"] button')].find((b) => b.textContent.trim() === 'Bağlantıyı kaldır').click(), true)`);
    await waitFor(`!document.querySelector('[data-testid^="deploy-target-"]')`, "server removed");
    const afterRemoval = await serverRun("/bin/sh", ["-c", `GIT_ASKPASS="$(ls -d "$HOME"/.tayyar-deploy/*/askpass)" GIT_TERMINAL_PROMPT=0 git -c credential.helper= ls-remote "$(cat "$HOME"/.tayyar-deploy/*/url)"`]);
    if (afterRemoval.code === 0) throw new Error("the removed server can still read the repository");
  } finally {
    rmSync(deployHome, { recursive: true, force: true });
  }
  step("connect a server (ADR-082): relative folder refused; the command from settings run by sh installs the deployment (files and command in the folder, no .git there, no token on screen); the page shows it connected and successful; removing it ends the access");

  // Repository maintenance and integrity check from the admin panel (ADR-081).
  await go(`${base}/admin/maintenance`);
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Repo bakımını çalıştır')`, "maintenance page");
  await clickText("Repo bakımını çalıştır");
  await waitFor(`/repo sıkıştırıldı · \\d+ repoda yapılacak iş yoktu/.test(document.body.innerText)`, "repository maintenance finished", 120000);
  await clickText("Bütünlük kontrolü yap");
  await waitFor(`/repo kontrol edildi · bozulma yok/.test(document.body.innerText)`, "integrity check finished clean", 180000);
  await shot("maintenance");
  step("ADMIN (ADR-081): repository maintenance and the integrity check started from the panel; both finished, no damage found");

  // 5. Log out, open the link: the token leaves the address bar.
  await clickText("Çıkış");
  await waitFor(`location.pathname === '/login'`, "logout");
  await go(`${base}/settings/security`);
  await waitFor(`location.pathname === '/login'`, "logged out really");
  step("logout → protected pages redirect to /login");

  const linkUrl = new URL(link);
  await go(`${base}${linkUrl.pathname}${linkUrl.hash}`);
  await waitFor(`!!document.querySelector('form[aria-label="Parola belirleme"]')`, "setup form");
  if ((await evaluate("location.href")).includes("token")) throw new Error("token still in URL");
  await fill('input[name="newPassword"]', "kisa");
  await waitFor(`!!document.querySelector('[data-testid=password-problems]')`, "live policy hint");
  let newPassword = "yesil kalem mavi defter cuma";
  await fill('input[name="newPassword"]', newPassword);
  await fill('input[name="confirm"]', newPassword);
  await submit("Parola belirleme");
  await waitFor(`document.body.innerText.includes('Parolanız belirlendi')`, "reset success");
  step("activation link: token removed from URL, live policy hint, password set");

  // 6. Re-using the same link fails.
  await go(`${base}${linkUrl.pathname}${linkUrl.hash}`);
  await waitFor(`!!document.querySelector('form[aria-label="Parola belirleme"]')`, "setup form again");
  await fill('input[name="newPassword"]', newPassword + " iki");
  await fill('input[name="confirm"]', newPassword + " iki");
  await submit("Parola belirleme");
  await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('geçersiz')`, "reuse rejected");
  step("reused activation link rejected");

  // 6b. Phase 9: forgot password → e-mail → new password; the old one stops working.
  await go(`${base}/login`);
  await waitFor(`[...document.querySelectorAll('a')].some((a) => a.textContent === 'Parolamı unuttum')`, "forgot password link");
  await evaluate(`[...document.querySelectorAll('a')].find((a) => a.textContent === 'Parolamı unuttum').click() ?? true`);
  await waitFor(`location.pathname === '/forgot-password' && !!document.querySelector('form[aria-label="Parola sıfırlama"]')`, "forgot password form");
  const askedAt = Date.now() - 1000;
  await fill('form[aria-label="Parola sıfırlama"] input[name="login"]', newEmail);
  await submit("Parola sıfırlama");
  await waitFor(`document.body.innerText.includes('etkin bir hesap varsa')`, "neutral answer");
  const resetMail = await mailTo(newEmail, askedAt, "password reset");
  const resetUrl = new URL(linkIn(resetMail.text));
  await go(`${base}/forgot-password`);
  await waitFor(`!!document.querySelector('form[aria-label="Parola sıfırlama"]')`, "forgot password form again");
  await fill('form[aria-label="Parola sıfırlama"] input[name="login"]', "olmayan-kullanici-xyz");
  await submit("Parola sıfırlama");
  await waitFor(`document.body.innerText.includes('etkin bir hesap varsa')`, "same answer for an unknown account");
  await go(`${base}${resetUrl.pathname}${resetUrl.hash}`);
  await waitFor(`!!document.querySelector('form[aria-label="Parola belirleme"]')`, "reset form");
  if ((await evaluate("location.href")).includes("token")) throw new Error("reset token still in URL");
  const oldPassword = newPassword;
  newPassword = "turuncu bisiklet sabah denizi";
  await fill('input[name="newPassword"]', newPassword);
  await fill('input[name="confirm"]', newPassword);
  await submit("Parola belirleme");
  await waitFor(`document.body.innerText.includes('Parolanız belirlendi')`, "password reset");
  await go(`${base}/login`);
  await waitFor(`!!document.querySelector('form[aria-label="Giriş"]')`, "login form");
  await fill('input[name="login"]', newName);
  await fill('input[name="password"]', oldPassword);
  await submit("Giriş");
  await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('hatalı')`, "old password refused");
  step("forgot password: neutral answer (also for an unknown account), reset link by e-mail, token left the URL, new password set, old password refused");

  // 7. New user logs in (USER: no MFA required) and creates a PAT.
  await go(`${base}/login?next=/settings/security`);
  await waitFor(`!!document.querySelector('form[aria-label="Giriş"]')`, "login form");
  await fill('input[name="login"]', newName);
  await fill('input[name="password"]', newPassword);
  await submit("Giriş");
  await waitFor(`location.pathname === '/settings/security' && !!document.querySelector('form[aria-label="Token oluştur"]')`, "security page");
  await fill('input[name="name"]', "ui-test");
  await submit("Token oluştur");
  const pat = await waitFor(`document.querySelector('[data-testid=one-time-secret]')?.textContent`, "pat");
  if (!pat.startsWith("tyrp_")) throw new Error("bad pat");
  await waitFor(`document.body.innerText.includes('bu oturum')`, "sessions list");
  step("new USER login → next= honoured, PAT created and shown once, session list rendered");

  // 7b. The member sees the project with their role, without management controls.
  await go(`${base}/projects`);
  await waitFor(`!!document.querySelector('[data-testid="project-${projectSlug}"]')?.textContent.includes('Geliştirici')`, "project in list");
  if (await evaluate(`[...document.querySelectorAll('a')].some((a) => a.textContent === 'Yeni proje')`)) throw new Error("USER sees the create link");
  await go(`${base}/projects/${projectSlug}`);
  await waitFor(`!!document.querySelector('[data-testid="member-${newName}"]')`, "member list as DEVELOPER");
  if (await evaluate(`!!document.querySelector('form[aria-label="Üye ekle"]') || [...document.querySelectorAll('button')].some((b) => b.textContent === 'Çıkar')`)) {
    throw new Error("DEVELOPER sees management controls");
  }
  await go(`${base}/projects/yok-boyle-bir-proje`);
  await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('Proje bulunamadı ya da erişim yetkiniz yok')`, "neutral not-found message");
  step("member sees the project and its role, no management controls; unknown project → neutral message");

  // 7c. The DEVELOPER browses the repository but has no settings.
  await go(`${base}/projects/${projectSlug}`);
  await waitFor(`!!document.querySelector('[data-testid="repo-${projectSlug}/${repoSlug}"]')`, "repo in project list");
  await go(`${base}/${projectSlug}/${repoSlug}`);
  await waitFor(`!!document.querySelector('[data-testid="entry-README.md"]')`, "tree as DEVELOPER");
  if (await evaluate(`[...document.querySelectorAll('nav[aria-label=Repo] a, nav[aria-label="Bu repo"] a')].some((a) => a.textContent === 'Ayarlar')`)) throw new Error("DEVELOPER sees settings tab");
  await go(`${base}/${projectSlug}/${repoSlug}/settings`);
  await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('yetkiniz yok')`, "settings refused");
  step("DEVELOPER browses the repository, has no settings tab or page");

  // Phase 17: the ADMIN's search repository is not in the DEVELOPER's results, nor searchable directly.
  if (searchRepo) {
    await go(`${base}/search?q=${encodeURIComponent(searchRepo.word)}`);
    await waitFor(`document.body.innerText.includes('Sonuç bulunamadı.')`, "no results for the DEVELOPER");
    const status = await evaluate(`fetch('/api/v1/repos${searchRepo.path}/search/code?q=${searchRepo.word}').then((r) => r.status)`);
    const paths = await evaluate(`fetch('/api/v1/repos${searchRepo.path}/paths?ref=main').then((r) => r.status)`);
    if (status !== 404 || paths !== 404) throw new Error(`hidden repository search ${status}, paths ${paths}`);
    step("DEVELOPER: code search does not show a repository they cannot read; its search and file list answer 404");
    // Phase 18: nor its blame
    const blameStatus = await evaluate(`fetch('/api/v1/repos${searchRepo.path}/blame?ref=main&path=src/hooks/useOturum.ts').then((r) => r.status)`);
    if (blameStatus !== 404) throw new Error(`hidden repository blame ${blameStatus}`);
    await go(`${base}${searchRepo.path}/blame/main/src/hooks/useOturum.ts`);
    await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('Repo bulunamadı ya da erişim yetkiniz yok')`, "blame page refused");
    step("DEVELOPER: the blame of a repository they cannot read is refused (page and API 404)");
    // Phase 19: nor who could be mentioned there
    const mentionableStatus = await evaluate(`fetch('/api/v1/repos${searchRepo.path}/mentionable?q=').then((r) => r.status)`);
    if (mentionableStatus !== 404) throw new Error(`hidden repository mentionable ${mentionableStatus}`);
    step("DEVELOPER: mention suggestions of a repository they cannot read answer 404");
  }

  // Phase 16: the editor of a repository the DEVELOPER cannot read says so, and the API refuses the commit.
  if (siteRepoPath) {
    await go(`${base}${siteRepoPath}/edit/main/site/index.html`);
    await waitFor(`!!document.querySelector('[role=alert]')?.textContent.includes('Repo bulunamadı ya da erişim yetkiniz yok')`, "editor refused");
    const status = await evaluate(`fetch('/api/v1/auth/session').then((r) => r.json()).then((s) => fetch('/api/v1/repos${siteRepoPath}/commits', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrfToken }, body: JSON.stringify({ branch: 'main', baseOid: null, message: 'x', changes: [{ op: 'delete', path: 'x' }], target: { kind: 'direct' } }) })).then((r) => r.status)`);
    if (status !== 404) throw new Error(`commit to a hidden repository: ${status}`);
    step("DEVELOPER: the editor of a repository they cannot read is refused, the commit API answers 404");
  }

  // Phase 15 (O3): the DEVELOPER cannot read the ADMIN's repository, so neither its site nor the preview.
  if (pagesSiteUrl) {
    for (const url of [pagesSiteUrl, pagesPreviewUrl]) {
      await go(url);
      // the same answer as for a site that does not exist: no way to tell a private site is there
      await waitFor(`location.pathname === '/pages-auth' && document.querySelector('h1')?.textContent === 'Site bulunamadı'`, `site refused to the DEVELOPER (${url})`, 15000);
    }
    step("Pages: the DEVELOPER without access to the repository is refused the site and its preview, with the same answer as for a missing site");
  }

  // Phase 8: a DEVELOPER reads releases and tags, without write controls.
  await go(`${base}/${projectSlug}/${repoSlug}/releases`);
  await waitFor(`!!document.querySelector('[data-testid="release-v0.2.0"]')`, "release list as DEVELOPER");
  if (await evaluate(`!!document.querySelector('[data-testid="release-v0.2.0"] button') || [...document.querySelectorAll('a')].some((a) => a.textContent.includes('Yeni sürüm'))`)) throw new Error("DEVELOPER sees release controls");
  await go(`${base}/${projectSlug}/${repoSlug}/tags`);
  await waitFor(`!!document.querySelector('[data-testid="tag-v0.1.0"]')`, "tag list as DEVELOPER");
  if (await evaluate(`!!document.querySelector('form[aria-label="Etiket oluştur"]') || !!document.querySelector('[data-testid="tag-v0.1.0"] button')`)) throw new Error("DEVELOPER sees tag controls");
  step("DEVELOPER reads releases and tags, no release or tag controls");

  // Phase 11, ADR-062: the assignee sees the issue under "Sizi bekleyenler" on the dashboard.
  await go(`${base}/`);
  await waitFor(`!!document.querySelector('section[aria-labelledby=waiting-heading] a[href="${issuePath}"]')`, "assigned issue on the dashboard");
  step("DEVELOPER: assigned issue listed on the dashboard");

  // 7d. Phase 6: the reviewer sees the notifications, opens the pull request from one,
  // merges it and deletes the source branch.
  await go(`${base}/`);
  await waitFor(`!!document.querySelector('a[href="/notifications"][aria-label*="okunmamış"]')`, "bell with unread notifications");
  await go(`${base}/notifications`);
  await waitFor(`document.querySelectorAll('ul[aria-label=Bildirimler] li').length >= 2`, "review request and comment notifications");
  if (!(await evaluate(`document.querySelector('ul[aria-label=Bildirimler]').innerText.includes('sizden inceleme istedi')`))) throw new Error("no review request notification");
  // Phase 19: the mention from 5b''' leads to the issue
  if (!(await evaluate(`[...document.querySelectorAll('ul[aria-label=Bildirimler] li')].some((li) => li.innerText.includes('sizden bahsetti') && !!li.querySelector('a[href="${issuePath}"]'))`))) throw new Error("no mention notification");
  await shot("notifications");
  await evaluate(`[...document.querySelectorAll('ul[aria-label=Bildirimler] li')].find((li) => li.textContent.includes('sizden inceleme istedi')).querySelector('a').click() ?? true`);
  await waitFor(`location.pathname === ${JSON.stringify(pullPath)}`, "pull request opened from the notification");
  // Phase 7: no merge before an approval; the reviewer replies to the thread and approves on the files tab.
  await waitFor(`document.querySelector('[data-testid=merge-box]')?.textContent.includes('0/1 onay')`, "merge blocked for the reviewer");
  // Phase 21: the DEVELOPER owns xss.html: the merge waits for them as code owner too
  await waitFor(`(document.querySelector('[data-testid=code-owner-pending]')?.textContent ?? '').startsWith('Kod sahibi onayı bekleniyor: ${newName} (1 dosya: xss.html')`, "code owner pending in the merge box");
  if (await evaluate(`!!document.querySelector('form[aria-label=Merge]')`)) throw new Error("merge offered without an approval");
  await waitFor(`!!document.querySelector('[data-testid=review-thread]')`, "thread in the conversation");
  await clickText("Yanıt yaz…");
  await fillTextarea('form[aria-label="Yanıtla"] textarea', "Düzeltildi, teşekkürler.");
  await submit("Yanıtla");
  await waitFor(`[...document.querySelectorAll('[data-testid=line-comment]')].some((c) => c.textContent.includes('Düzeltildi'))`, "reply in the thread");
  await go(`${base}${pullPath}/files`);
  await waitFor(`document.querySelector('[data-testid=file-owners]')?.textContent === 'Kod sahibi:${newName}'`, "owner in the file header");
  await shot("codeowners-files", true);
  // Phase 20: the DEVELOPER applies the author's suggestion, then suggests on two lines and commits both together
  await waitFor(`!!document.querySelector('[data-testid=suggestion][data-state=open]')`, "the author's suggestion for the reviewer");
  await clickText("Öneriyi uygula");
  await waitFor(`document.querySelector('form[aria-label="Öneri commit mesajı"] input')?.value === 'Öneri uygulandı'`, "commit message of one suggestion");
  await submit("Öneri commit mesajı");
  await waitFor(`!!document.querySelector('button[aria-label="xss.html yeni 1. satıra yorum ekle"]') && !document.querySelector('[data-testid=suggestion]') && document.querySelector('tr[data-kind=add] td:last-child')?.textContent.includes('<p>güvenli</p>')`, "suggestion committed, diff shows the new lines");
  for (const [line, text] of [[1, "<p>bir</p>"], [2, "<p>iki son</p>"]]) {
    await evaluate(`document.querySelector('button[aria-label="xss.html yeni ${line}. satıra yorum ekle"]').click() ?? true`);
    await waitFor(`!!document.querySelector('form[aria-label="Satır yorumu"] textarea')`, `line ${line} comment form`);
    await fillTextarea('form[aria-label="Satır yorumu"] textarea', `${FENCE}suggestion\n${text}\n${FENCE}`);
    await submit("Satır yorumu");
    await waitFor(`document.querySelectorAll('[data-testid=draft-comment]').length === ${line}`, `draft ${line}`);
  }
  await clickText("İncelemeyi tamamla (2)");
  await waitFor(`!!document.querySelector('form[aria-label="İncelemeyi gönder"]')`, "review form with two suggestions");
  await submit("İncelemeyi gönder");
  await waitFor(`document.querySelectorAll('[data-testid=suggestion][data-state=open]').length === 2`, "two suggestion boxes");
  await evaluate(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Topluya ekle').forEach((b) => b.click()) ?? true`);
  await waitFor(`document.querySelector('[data-testid=suggestion-batch]')?.textContent.includes('2 öneri seçili')`, "bar with two suggestions");
  await shot("suggestion-batch");
  await clickText("Önerileri commit et (2)");
  await waitFor(`document.querySelector('[data-testid=suggestion-batch] form input')?.value === '2 öneri uygulandı'`, "commit message of two suggestions");
  await submit("Öneri commit mesajı");
  await waitFor(`!document.querySelector('[data-testid=suggestion-batch]') && [...document.querySelectorAll('tr[data-kind=add] td:last-child')].map((td) => td.textContent).join('|').includes('<p>bir</p>|+<p>iki son</p>')`, "both suggestions in one commit");
  await go(`${base}${pullPath}`);
  // applying resolved the threads, which start collapsed; opened, the box says applied, with the commit
  await waitFor(`document.querySelectorAll('[data-testid=event-suggestions_applied]').length === 2 && [...document.querySelectorAll('[data-testid=review-thread]')].filter((t) => t.textContent.includes('çözüldü · ${newName}')).length >= 3`, "applied suggestions in the timeline, their threads resolved by the reviewer");
  await evaluate(`[...document.querySelectorAll('[data-testid=review-thread]')].find((t) => t.textContent.includes('çözüldü · ${newName}')).querySelector('button[aria-expanded=false]').click() ?? true`);
  await waitFor(`/uygulandı · [0-9a-f]{7}/.test(document.querySelector('[data-testid=suggestion][data-state=applied]')?.textContent ?? '')`, "the box marked applied with the commit");
  step("suggestion (ADR-072): the DEVELOPER reviewer applied the author's suggestion in one commit, then committed two of their own together from the bar; the timeline and the boxes show it");
  await go(`${base}${pullPath}/files`);
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'İncelemeyi tamamla')`, "review bar");
  await clickText("İncelemeyi tamamla");
  await evaluate(`document.querySelector('form[aria-label="İncelemeyi gönder"] input[value=approve]').click() ?? true`);
  await submit("İncelemeyi gönder");
  await waitFor(`!!document.querySelector('[role=status], [role=alert]')?.textContent.includes('onayladınız')`, "approved");
  await go(`${base}${pullPath}`);
  await waitFor(`!!document.querySelector('[data-testid=review-approved]') && !!document.querySelector('[data-testid="reviewer-${newName}"] [aria-label=onayladı]')`, "approval in the timeline and the reviewer list");
  await waitFor(`!!document.querySelector('form[aria-label=Merge]') && document.querySelector('[data-testid=merge-box]').textContent.includes('1/1 onay') && document.querySelector('[data-testid=merge-box]').textContent.includes('Kod sahipleri onayladı')`, "merge form for the DEVELOPER reviewer");
  step("code owners (ADR-073): the merge waited for the owner of xss.html, the files tab named them, their approval met it");
  await shot("pull-approved", true);
  await submit("Merge");
  await waitFor(`document.querySelector('[data-testid=merge-status]')?.textContent.includes('merge edildi')`, "merged");
  await waitFor(`!!document.querySelector('[data-testid=event-merged]')`, "merge in the timeline");
  await clickText("Dalı sil");
  await waitFor(`document.querySelector('[data-testid=merge-status]')?.textContent.includes('silindi') && !!document.querySelector('[data-testid=event-branch_deleted]')`, "source branch deleted");
  await shot("pull-merged");
  await go(`${base}/notifications`);
  await waitFor(`!document.querySelector('ul[aria-label=Bildirimler] li') || ![...document.querySelectorAll('ul[aria-label=Bildirimler] li')].some((li) => li.textContent.includes('sizden inceleme istedi'))`, "opened notification marked read");
  step("reviewer: bell and notifications, opened the pull request from one, no merge before approval, replied to the thread, approved on the files tab, merged it (merge commit), deleted the source branch");

  // Phase 11: the merge into main closed the issue; the assignee comments and reopens it.
  await go(`${base}${issuePath}`);
  await waitFor(`document.querySelector('[data-testid=issue-state]')?.textContent === 'Kapalı · tamamlandı' && !!document.querySelector('[data-testid=event-closed_by_pull_request]')`, "issue closed by the merge");
  await fillTextarea('form[aria-label="Yorum ekle"] textarea', "Tekrar oluyor, **açıyorum**.");
  await submit("Yorum ekle");
  await waitFor(`[...document.querySelectorAll('[data-testid=comment] strong')].some((s) => s.textContent === 'açıyorum')`, "issue comment rendered as Markdown");
  await clickText("Yeniden aç");
  await waitFor(`document.querySelector('[data-testid=issue-state]')?.textContent === 'Açık' && !!document.querySelector('[data-testid=event-reopened]')`, "issue reopened");
  await clickText("Tamamlandı olarak kapat");
  await waitFor(`document.querySelector('[data-testid=issue-state]')?.textContent === 'Kapalı · tamamlandı' && document.querySelectorAll('[data-testid=event-closed]').length === 1`, "issue closed by hand");
  step("issue closed by the pull request merge into main; assignee commented (Markdown), reopened and closed it");

  // 8. Non-admin cannot open the admin page.
  await go(`${base}/admin/users`);
  await waitFor(`location.pathname === '/'`, "non-admin redirected");
  step("USER on /admin/users → redirected (API also returns 403)");

  // 9. No tokens in web storage.
  const storage = await evaluate(`JSON.stringify({ l: Object.keys(localStorage), s: Object.keys(sessionStorage), c: document.cookie })`);
  if (storage !== JSON.stringify({ l: [], s: [], c: "" })) throw new Error(`storage not empty: ${storage}`);
  step("localStorage/sessionStorage empty, session cookie not readable from JS");

  // 10. Negative: injected inline handler (XSS shape) must be blocked by the CSP.
  const before = problems.length;
  await evaluate(`(() => { const d = document.createElement('div'); d.innerHTML = '<img src="/nope.png" onerror="window.__xss = 1">'; document.body.append(d); return true; })()`);
  await sleep(1000);
  if (await evaluate("window.__xss === 1")) throw new Error("inline handler executed: CSP not enforced");
  const blocked = problems.slice(before).filter((p) => /Content Security Policy/i.test(p));
  if (blocked.length === 0) throw new Error("no CSP violation reported for inline handler");
  problems.splice(before); // expected violations, not failures
  step("injected inline onerror handler blocked by CSP");

  const csp = problems.filter((p) => /Content Security Policy|Refused/i.test(p));
  // 4xx responses from the API are expected (wrong password, wrong code, reused link, hidden project).
  const unexpected = problems.filter((p) => !/status of (400|401|403|404|429)/.test(p));
  console.log(`CSP violations: ${csp.length}`);
  console.log(`other unexpected console errors: ${unexpected.length - csp.length}`);
  for (const p of unexpected) console.log("  " + p.slice(0, 300));
  process.exitCode = unexpected.length ? 1 : 0;
} catch (err) {
  console.error("✗", err.message);
  for (const p of problems) console.log("  " + p.slice(0, 300));
  process.exitCode = 1;
} finally {
  ws.close();
  const exited = new Promise((r) => chrome.once("exit", r));
  chrome.kill();
  await exited;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

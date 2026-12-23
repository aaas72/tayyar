// SSH smoke test of the git-ssh image with the real sshd (CI, P5-11):
//   node infrastructure/git-ssh/smoke.mjs <image>
// A stub internal API (node, same image) answers key lookups and
// authorizations; a real git client clones and pushes over SSH, and a
// refused path shows the API's message. Needs docker, git, ssh, ssh-keygen.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const image = process.argv[2];
if (!image) {
  console.error("usage: node smoke.mjs <git-ssh image>");
  process.exit(2);
}
const id = `tayyar-ssh-smoke-${process.pid}`;
const work = mkdtempSync(join(tmpdir(), "tayyar-ssh-smoke-"));
const PORT = process.env.SMOKE_PORT ?? "22299";
const KEY_ID = "0193a5b2-7c4d-7e8f-9a0b-1c2d3e4f5a6b";
const REPO = "repositories/aa/bb/0193a5b2-7c4d-7e8f-9a0b-1c2d3e4f5a6c.git";
const token = Array.from({ length: 48 }, () => "abcdef0123456789"[Math.floor(Math.random() * 16)]).join("");

const run = (cmd, args, { env = {}, cwd } = {}) =>
  new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), 60_000);
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
const must = async (what, cmd, args, opts) => {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${what} failed (${r.code}): ${r.err.slice(-500)}`);
  return r;
};
const ok = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`✓ ${what}`);
};

const stub = `
const http = require('node:http');
const pub = process.env.PUB.trim().split(' ').slice(0, 2).join(' ');
http.createServer((req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== 'Bearer ' + process.env.TOKEN) return send(401, {});
  if (req.url.startsWith('/internal/ssh/keys?fingerprint=')) return send(200, { keyId: '${KEY_ID}', publicKey: pub });
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const r = JSON.parse(body || '{}');
    if (r.path.includes('denied')) return send(200, { allowed: false, message: 'Permission denied.' });
    send(200, { allowed: true, repositoryPath: '${REPO}', hookToken: '' });
  });
}).listen(3101, '0.0.0.0');`;

try {
  await must("ssh-keygen", "ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "smoke", "-f", join(work, "id")]);
  await must("network", "docker", ["network", "create", id]);
  await must("volume", "docker", ["volume", "create", id]);
  // A bare repository in the storage volume, owned by the git user (10001).
  await must("bare repo", "docker", ["run", "--rm", "--user", "10001:10001", "-v", `${id}:/srv/git`, "--entrypoint", "git", image, "init", "-q", "--bare", "-b", "main", `/srv/git/${REPO}`]);
  await must("stub api", "docker", [
    // No bind mount: the temp dir is 0700 and the image runs as UID 10001.
    "run", "-d", "--name", `${id}-api`, "--network", id, "--network-alias", "api-internal", "-e", `TOKEN=${token}`,
    "-e", `PUB=${readFileSync(join(work, "id.pub"), "utf8")}`, "--entrypoint", "node", image, "-e", stub,
  ]);
  await must("git-ssh", "docker", [
    "run", "-d", "--name", `${id}-ssh`, "--network", id, "-p", `127.0.0.1:${PORT}:2222`, "-e", `GIT_SSH_INTERNAL_TOKEN=${token}`,
    "-v", `${id}:/srv/git`, "--read-only", "--tmpfs", "/tmp", "--tmpfs", "/run/tayyar-ssh:uid=10001,gid=10001,mode=0700",
    "--tmpfs", "/etc/tayyar-ssh/host-keys:uid=10001,gid=10001,mode=0700", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges:true", image,
  ]);
  for (let i = 0; i < 60; i++) {
    const s = await run("docker", ["inspect", "-f", "{{.State.Health.Status}}", `${id}-ssh`]);
    if (s.out.trim() === "healthy") break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  const ssh = `ssh -i ${join(work, "id")} -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -o LogLevel=ERROR`;
  const gitEnv = { GIT_SSH_COMMAND: ssh, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const url = `ssh://git@127.0.0.1:${PORT}/team/app.git`;
  const src = join(work, "src");
  await must("init", "git", ["init", "-q", "-b", "main", src]);
  writeFileSync(join(src, "README.md"), "# smoke\n");
  await must("add", "git", ["-C", src, "add", "."]);
  await must("commit", "git", ["-C", src, "-c", "user.name=Smoke", "-c", "user.email=smoke@example.test", "commit", "-qm", "smoke"]);
  await must("push over SSH", "git", ["-C", src, "push", "-q", url, "main"], { env: gitEnv });
  ok(true, "push over SSH through sshd, AuthorizedKeysCommand and the forced command");
  const clone = await must("clone over SSH", "git", ["-c", "protocol.version=2", "clone", "-q", url, join(work, "clone")], { env: { ...gitEnv, GIT_TRACE_PACKET: "1" } });
  ok(readFileSync(join(work, "clone", "README.md"), "utf8") === "# smoke\n" && clone.err.includes("version 2"), "clone over SSH with protocol v2");
  const denied = await run("git", ["ls-remote", `ssh://git@127.0.0.1:${PORT}/team/denied.git`], { env: gitEnv });
  ok(denied.code !== 0 && denied.err.includes("Tayyar: Permission denied."), "a refused repository shows the API's message");
  const shell = await run("ssh", [...ssh.split(" ").slice(1), "-p", PORT, "git@127.0.0.1", "id"]);
  ok(shell.code !== 0 && !shell.out.includes("uid="), "arbitrary commands are refused");
  const ps = await must("ps", "docker", ["exec", `${id}-ssh`, "id", "-u"]);
  ok(ps.out.trim() === "10001", "sshd runs as UID 10001");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  const logs = await run("docker", ["logs", `${id}-ssh`]);
  console.error(logs.out.slice(-2000), logs.err.slice(-2000));
  const api = await run("docker", ["logs", `${id}-api`]);
  console.error(api.out.slice(-2000), api.err.slice(-2000));
  process.exitCode = 1;
} finally {
  await run("docker", ["rm", "-f", `${id}-ssh`, `${id}-api`]);
  await run("docker", ["network", "rm", id]);
  await run("docker", ["volume", "rm", id]);
  rmSync(work, { recursive: true, force: true });
}

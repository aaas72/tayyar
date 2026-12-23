#!/usr/bin/env node
// Production and staging helpers (Phase 10, ADR-056). No shell: every process
// gets an argument array; no secret value is ever printed.
//
//   node scripts/deploy.mjs secrets [--dir DIR] [--db NAME]
//       Random secrets as files for docker-compose.prod.yml. The directory is
//       0700 and is what protects them on the host; the files are 0644 because
//       Compose bind-mounts them unchanged and the containers run as non-root
//       UIDs (postgres 70, nginx 101, app 10001). Each container sees only
//       the secrets listed for it.
//       Default DIR: .staging/secrets. Existing files are kept, so running it
//       again never replaces a key that data is encrypted with.
//   node scripts/deploy.mjs staging-certs
//       A local CA and a server certificate for the staging stack in
//       .staging/tls (127.0.0.1, localhost, mailpit). Staging only.
//   node scripts/deploy.mjs staging <docker compose arguments…>
//       docker compose for the local staging stack, e.g. `staging up -d --build --wait`.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const STAGING = join(ROOT, ".staging");
const [command, ...rest] = process.argv.slice(2);

function option(name, fallback) {
  const i = rest.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = rest[i + 1];
  if (!value || value.startsWith("--")) fail(`--${name} needs a value`);
  return value;
}
function fail(message) {
  console.error(`deploy: ${message}`);
  process.exit(2);
}
function run(program, args, opts = {}) {
  const r = spawnSync(program, args, { stdio: opts.quiet ? ["ignore", "ignore", "pipe"] : "inherit", cwd: opts.cwd ?? ROOT, encoding: "utf8" });
  if (r.error) fail(`${program}: ${r.error.message}`);
  if (r.status !== 0 && !opts.allowFailure) fail(`${program} ${args[0]} failed (${r.status})${opts.quiet && r.stderr ? `: ${r.stderr.trim().split("\n").pop()}` : ""}`);
  return r.status ?? 1;
}
/** Writes a secret file once; an existing file is left alone. */
function secretFile(dir, name, value, written) {
  const path = join(dir, name);
  if (existsSync(path)) return;
  writeFileSync(path, `${value}\n`, { mode: 0o644 });
  chmodSync(path, 0o644);
  written.push(name);
}

const token = (bytes = 32) => randomBytes(bytes).toString("base64url");

function secrets() {
  const dir = resolve(option("dir", join(STAGING, "secrets")));
  const db = option("db", "tayyar");
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(db)) fail("--db: a plain database name");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const written = [];
  // Role passwords first; the URLs are built from them only when created together.
  const read = (name) => (existsSync(join(dir, name)) ? null : token());
  const migrator = read("tayyar_migrator_password");
  const app = read("tayyar_app_password");
  secretFile(dir, "postgres_password", token(), written);
  if (migrator) secretFile(dir, "tayyar_migrator_password", migrator, written);
  if (app) secretFile(dir, "tayyar_app_password", app, written);
  if (app) secretFile(dir, "database_url", `postgresql://tayyar_app:${app}@postgres:5432/${db}`, written);
  if (migrator) secretFile(dir, "migration_database_url", `postgresql://tayyar_migrator:${migrator}@postgres:5432/${db}`, written);
  secretFile(dir, "mfa_encryption_key", randomBytes(32).toString("base64"), written);
  secretFile(dir, "git_ssh_internal_token", token(48), written);
  secretFile(dir, "ci_runner_token", token(48), written);
  secretFile(dir, "backup_encryption_key", randomBytes(32).toString("base64"), written);
  // Empty unless the SMTP relay needs a login (then also set SMTP_USER), and
  // unless an MFA key rotation is under way (INSTALL.md §8).
  for (const name of ["smtp_password", "mfa_previous_encryption_key"]) {
    if (!existsSync(join(dir, name))) {
      writeFileSync(join(dir, name), "", { mode: 0o644 });
      written.push(`${name} (empty)`);
    }
  }
  console.log(`secrets in ${dir}: ${written.length ? `created ${written.join(", ")}` : "all present, nothing changed"}`);
  console.log("Keep a copy of mfa_encryption_key and backup_encryption_key outside the server: without them TOTP secrets and backups cannot be read.");
}

function stagingCerts() {
  const dir = join(STAGING, "tls");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = (name) => join(dir, name);
  if (!existsSync(p("ca.crt"))) {
    run("openssl", ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", p("ca.key")], { quiet: true });
    run("openssl", ["req", "-x509", "-new", "-key", p("ca.key"), "-sha256", "-days", "365", "-subj", "/CN=Tayyar Staging CA", "-out", p("ca.crt")], { quiet: true });
  }
  writeFileSync(p("server.ext"), ["basicConstraints=CA:FALSE", "keyUsage=digitalSignature", "extendedKeyUsage=serverAuth", "subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:mailpit,DNS:git.staging.internal,DNS:*.pages.staging.test", ""].join("\n"));
  run("openssl", ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", p("server.key")], { quiet: true });
  run("openssl", ["req", "-new", "-key", p("server.key"), "-subj", "/CN=127.0.0.1", "-out", p("server.csr")], { quiet: true });
  run("openssl", ["x509", "-req", "-in", p("server.csr"), "-CA", p("ca.crt"), "-CAkey", p("ca.key"), "-CAserial", p("ca.srl"), "-CAcreateserial", "-days", "90", "-sha256", "-extfile", p("server.ext"), "-out", p("server.crt")], { quiet: true });
  chmodSync(p("ca.key"), 0o600);
  chmodSync(p("server.key"), 0o644); // nginx reads it as UID 101; the 0700 directory protects it
  console.log(`staging certificates in ${dir}: ca.crt (trust this one), server.crt/server.key (90 days)`);
}

function staging() {
  if (!existsSync(join(STAGING, "secrets", "database_url"))) fail("no staging secrets: run `node scripts/deploy.mjs secrets` first");
  if (!existsSync(join(STAGING, "tls", "server.crt"))) fail("no staging certificate: run `node scripts/deploy.mjs staging-certs` first");
  mkdirSync(join(STAGING, "backups"), { recursive: true, mode: 0o700 });
  mkdirSync(join(STAGING, "audit"), { recursive: true, mode: 0o700 });
  const args = ["compose", "-p", "tayyar-staging", "--env-file", "infrastructure/staging/staging.env", "-f", "docker-compose.prod.yml", "-f", "docker-compose.staging.yml", ...rest];
  process.exit(run("docker", args, { allowFailure: true }));
}

switch (command) {
  case "secrets":
    secrets();
    break;
  case "staging-certs":
    stagingCerts();
    break;
  case "staging":
    staging();
    break;
  default:
    console.error("usage: node scripts/deploy.mjs secrets [--dir DIR] [--db NAME] | staging-certs | staging <compose args…>");
    process.exit(2);
}

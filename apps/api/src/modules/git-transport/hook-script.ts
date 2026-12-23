/**
 * Source of the platform's pre-receive and post-receive hooks (GIT_ENGINE
 * §9, ADR-040 §7). They carry information and decide nothing: read the ref
 * updates from stdin, send them with the hook token to the internal API,
 * print its messages, exit with its verdict. No dependencies, no child
 * processes, CommonJS (hooks/package.json pins the module type). A
 * pre-receive that cannot reach the API refuses the push (fail closed).
 */
export type HookName = 'pre-receive' | 'post-receive';

export function hookScript(name: HookName, nodeBinary: string): string {
  if (!/^\/[^\s]+$/.test(nodeBinary)) throw new Error('the Node.js binary path must be absolute and contain no whitespace');
  return `#!${nodeBinary}
'use strict';
// Installed by Tayyar at startup; changes are overwritten.
const HOOK = ${JSON.stringify(name)};
const FAIL_CLOSED = HOOK === 'pre-receive';
const MAX_INPUT = 16 * 1024 * 1024;

function finish(code, lines) {
  for (const line of lines) process.stderr.write(String(line).replace(/[\\x00-\\x08\\x0b-\\x1f\\x7f]/g, '') + '\\n');
  process.exitCode = code;
}

function unavailable() {
  finish(FAIL_CLOSED ? 1 : 0, [FAIL_CLOSED ? 'Tayyar: the platform is temporarily unavailable, the push was refused. Please try again.' : 'Tayyar: the push was stored, but the platform could not record it yet.']);
}

const token = process.env.TAYYAR_HOOK_TOKEN;
const api = process.env.TAYYAR_INTERNAL_API;
if (!token || !api) {
  finish(FAIL_CLOSED ? 1 : 0, FAIL_CLOSED ? ['Tayyar: pushes are accepted only through Tayyar.'] : []);
} else {
  const chunks = [];
  let size = 0;
  process.stdin.on('data', (chunk) => {
    size += chunk.length;
    if (size <= MAX_INPUT) chunks.push(chunk);
  });
  process.stdin.on('end', () => {
    if (size > MAX_INPUT) return finish(1, ['Tayyar: too many ref updates in one push.']);
    const updates = Buffer.concat(chunks).toString('utf8').split('\\n').filter(Boolean).map((line) => {
      const [oldOid, newOid, ...ref] = line.split(' ');
      return { oldOid, newOid, ref: ref.join(' ') };
    });
    const body = JSON.stringify({ updates, quarantine: process.env.GIT_QUARANTINE_PATH || null });
    fetch(api + '/internal/hooks/' + HOOK, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body,
      signal: AbortSignal.timeout(60000),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('status ' + res.status))))
      .then((verdict) => {
        const messages = Array.isArray(verdict.messages) ? verdict.messages : [];
        finish(HOOK === 'pre-receive' && verdict.allow !== true ? 1 : 0, messages);
      })
      .catch(unavailable);
  });
}
`;
}

/**
 * Calls to the internal API (ADR-027) with the shared token.
 *
 * @param {import('./config.mjs').SshConfig} config
 * @param {string} path
 * @param {{ method?: string, body?: unknown, timeoutMs?: number }} [opts]
 * @returns {Promise<{ status: number, body: unknown }>}
 */
export async function internalCall(config, path, opts = {}) {
  const res = await fetch(`${config.internalApi}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      authorization: `Bearer ${config.token}`,
      ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

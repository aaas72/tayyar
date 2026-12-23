import type { NextFunction, Request, Response } from 'express';

/** POST /api/v1/repos/:namespace/:repo/commits */
const COMMITS = /^\/api\/v1\/repos\/[^/]+\/[^/]+\/commits$/;

/** JSON overhead around the file contents (paths, message, quoting). */
const OVERHEAD = 1024 * 1024;

/** Request body bytes a commit of `totalBytes` decoded bytes may take: base64 adds a third. */
export const commitBodyLimit = (totalBytes: number): number => Math.ceil((totalBytes * 4) / 3) + OVERHEAD;

/**
 * The commit route's own JSON body limit (ADR-067 §8). Every other route
 * keeps Nest's default parser (100 KB); this one reads up to `maxBytes`,
 * streamed and counted, and leaves the parsed body for Nest (the default
 * parser skips a request whose body was read). Requests without a session
 * cookie or token go to the default parser: nobody unauthenticated gets a
 * large buffer.
 */
export function webCommitBody(maxBytes: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST' || !COMMITS.test(req.path)) return next();
    if (!req.headers.cookie && !req.headers.authorization) return next();
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const encoding = (req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (type !== 'application/json' || encoding !== 'identity') return next();

    const tooLarge = () => {
      res.status(413).set('Connection', 'close').json({ statusCode: 413, error: 'Payload Too Large', message: 'too_large', limit: 'request' });
      // keep reading (and dropping) so the client sees the answer instead of a reset
      req.resume();
    };
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) return tooLarge();

    const chunks: Buffer[] = [];
    let seen = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      seen += chunk.length;
      if (seen > maxBytes) {
        done = true;
        chunks.length = 0;
        tooLarge();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
      } catch {
        res.status(400).json({ statusCode: 400, error: 'Bad Request', message: 'invalid_json' });
        return;
      }
      next();
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      next(err);
    });
  };
}

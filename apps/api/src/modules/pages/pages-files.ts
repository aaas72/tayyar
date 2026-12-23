import { lstat } from 'node:fs/promises';
import { extname, join } from 'node:path';

/**
 * Content types by extension (ADR-066 §5): a fixed table, no dependency and
 * no sniffing. Unknown extensions are octet-stream; text gets utf-8.
 */
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
};

export function pagesContentType(name: string): string {
  return TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

export const isHtml = (name: string): boolean => /\.html?$/i.test(name);

export type Resolved =
  | { kind: 'file'; file: string; status: 200 | 404; size: number; mtimeMs: number }
  | { kind: 'redirect'; location: string }
  | { kind: 'missing' }
  | { kind: 'bad' };

const MAX_PATH = 2048;

/**
 * The URL path as segments: percent-decoded, no `..`, NUL, backslash or
 * control characters, no empty or `.` segments in the middle. null = refuse.
 */
export function pathSegments(raw: string): string[] | null {
  if (!raw.startsWith('/') || raw.length > MAX_PATH) return null;
  const parts = raw.slice(1).split('/');
  const out: string[] = [];
  for (const [i, part] of parts.entries()) {
    let seg: string;
    try {
      seg = decodeURIComponent(part);
    } catch {
      return null;
    }
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    if (/[\\/\0-\x1f\x7f]/.test(seg) || seg === '..' || seg === '.') return null;
    if (seg === '' && i !== parts.length - 1) return null;
    out.push(seg);
  }
  return out;
}

async function fileAt(root: string, rel: string[]): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const st = await lstat(join(root, ...rel));
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

async function isDir(root: string, rel: string[]): Promise<boolean> {
  try {
    return (await lstat(join(root, ...rel))).isDirectory();
  } catch {
    return false;
  }
}

/**
 * ADR-066 §5 path resolution inside a published build: `/a/` → a/index.html;
 * `/a` → a, a.html, or a redirect to `/a/`; then the SPA fallback or
 * 404.html. `root` holds only regular files and directories (tar-extract).
 */
export async function resolvePagesPath(root: string, rawPath: string, query: string, spa: boolean): Promise<Resolved> {
  const segs = pathSegments(rawPath);
  if (!segs) return { kind: 'bad' };
  const last = segs.at(-1) ?? '';
  const dirPath = last === '';
  const base = dirPath ? segs.slice(0, -1) : segs;
  const found = async (rel: string[], status: 200 | 404 = 200): Promise<Resolved | null> => {
    const st = await fileAt(root, rel);
    return st ? { kind: 'file', file: join(root, ...rel), status, ...st } : null;
  };

  if (dirPath) {
    const hit = await found([...base, 'index.html']);
    if (hit) return hit;
  } else {
    const hit = (await found(base)) ?? (await found([...base.slice(0, -1), `${last}.html`]));
    if (hit) return hit;
    if ((await isDir(root, base)) && (await fileAt(root, [...base, 'index.html']))) {
      return { kind: 'redirect', location: `${rawPath}/${query}` };
    }
  }
  if (spa) {
    const index = await found(['index.html']);
    if (index) return index;
  }
  return (await found(['404.html'], 404)) ?? { kind: 'missing' };
}

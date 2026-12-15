#!/usr/bin/env node
/**
 * Local preview of the built site. Run `npm run build` first (npm run dev does both).
 * Nothing here is used by the deploy; Vercel serves dist/ directly.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const TYPES = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png',
}));

async function resolveFile(dist, pathname) {
  // Reject anything that escapes the build output, including encoded traversal.
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const target = path.resolve(dist, `.${decoded}`);
  if (target !== dist && !target.startsWith(`${dist}${path.sep}`)) return null;
  const candidates = decoded.endsWith('/') ? [path.join(target, 'index.html')] : [target, path.join(target, 'index.html')];
  for (const candidate of candidates) {
    try { if ((await stat(candidate)).isFile()) return candidate; } catch { /* try next */ }
  }
  return null;
}

export function createPreviewServer({ dist = DEFAULT_DIST } = {}) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const file = await resolveFile(dist, url.pathname);
    if (!file) {
      const fallback = path.join(dist, '404.html');
      try {
        response.writeHead(404, { 'content-type': TYPES.get('.html') });
        response.end(await readFile(fallback));
      } catch {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('404 Not Found');
      }
      return;
    }
    response.writeHead(200, { 'content-type': TYPES.get(path.extname(file)) ?? 'application/octet-stream' });
    response.end(await readFile(file));
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 4173);
  createPreviewServer().listen(port, () => {
    console.log(`미리보기: http://localhost:${port} (${DEFAULT_DIST})`);
  });
}

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathExists, resolveInside } from './fs-utils.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

export function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

async function resolveStaticFile(rootDir, urlPathname, spa) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return { status: 400, filePath: null };
  }

  const trimmed = decoded.replace(/^\/+/, '');
  const candidate = resolveInside(rootDir, trimmed || 'index.html');
  if (!candidate) {
    return { status: 403, filePath: null };
  }

  try {
    const stat = await fs.stat(candidate);
    if (stat.isFile()) {
      return { status: 200, filePath: candidate };
    }
    if (stat.isDirectory()) {
      const nestedIndex = path.join(candidate, 'index.html');
      if (await pathExists(nestedIndex)) {
        return { status: 200, filePath: nestedIndex };
      }
    }
  } catch {
    // Fall through to SPA / 404 handling.
  }

  if (spa && !path.extname(trimmed)) {
    const spaEntry = path.join(rootDir, 'index.html');
    if (await pathExists(spaEntry)) {
      return { status: 200, filePath: spaEntry };
    }
  }

  const custom404 = path.join(rootDir, '404.html');
  if (await pathExists(custom404)) {
    return { status: 404, filePath: custom404 };
  }

  return { status: 404, filePath: null };
}

/**
 * Start a zero-dependency local HTTP preview server for a built website directory.
 */
export function startPreviewServer(options) {
  const rootDir = path.resolve(options.dir);
  const host = options.host || '127.0.0.1';
  const port = Number.isInteger(options.port) ? options.port : 4173;
  const spa = Boolean(options.spa);
  const logger = options.logger;

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    const resolved = await resolveStaticFile(rootDir, reqUrl.pathname, spa);

    if (!resolved.filePath) {
      res.writeHead(resolved.status, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end(
        resolved.status === 403
          ? 'Forbidden'
          : resolved.status === 400
            ? 'Bad Request'
            : '404 Not Found'
      );
      logger?.dim(`${method} ${reqUrl.pathname} -> ${resolved.status}`);
      return;
    }

    const body = await fs.readFile(resolved.filePath);
    res.writeHead(resolved.status, {
      'Content-Type': getMimeType(resolved.filePath),
      'Content-Length': body.byteLength,
      'Cache-Control': 'no-cache',
    });

    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(body);
    }
    logger?.dim(`${method} ${reqUrl.pathname} -> ${resolved.status}`);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const url = `http://${host}:${actualPort}`;
      resolve({
        server,
        host,
        port: actualPort,
        url,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.closeAllConnections?.();
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

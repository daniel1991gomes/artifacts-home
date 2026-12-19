// Local server for the desktop: serves the home app and reads/writes the artifacts folder.
// Listens on 127.0.0.1 only.
//
//   node local/server.mjs [artifacts-folder]     (or ARTIFACTS_DIR=…, PORT=…)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFolder, NotFound } from './folder.mjs';

const APP_DIR = fileURLToPath(new URL('..', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const STATIC = new Set([
  'index.html', 'style.css', 'app.js', 'db.js', 'source.js', 'sandbox.js', 'storage.js', 'sw.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
]);
const MAX_BODY = 5 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Body must be JSON');
  }
}

export function startServer({ root, port = 8790, host = '127.0.0.1' }) {
  const folder = createFolder(resolve(root));
  const clients = new Set();

  const broadcast = event => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) res.write(line);
  };

  // Changes from Syncthing, the MCP server or another app: tell open pages.
  const pending = new Map();
  const watcher = watch(folder.root, { recursive: true }, (_, file) => {
    if (!file) return;
    const parts = file.split(sep);
    if (parts[0] !== 'artifacts' || parts.length !== 3) return;
    const [, id, name] = parts;
    const kind = name === 'data.json' ? 'data' : name === 'manifest.json' || name === 'index.html' ? 'artifacts' : null;
    if (!kind) return;
    const key = kind === 'data' ? `data:${id}` : 'artifacts';
    clearTimeout(pending.get(key));
    pending.set(key, setTimeout(async () => {
      pending.delete(key);
      if (kind === 'artifacts') return broadcast({ type: 'artifacts' });
      const record = await folder.readData(id).catch(() => null);
      if (record) broadcast({ type: 'data', id, record });
    }, 150));
  });

  async function handle(req, res) {
    // Only answer to our own host name, so other websites can't reach us via DNS rebinding.
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) throw new HttpError(403, 'Forbidden host');

    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname; // ids are decoded only after routing, so %2F can't add path segments
    const param = m => decodeURIComponent(m[1]);
    let m;

    if (req.method === 'GET' && path === '/api/config') {
      return send(res, 200, { kind: 'local' });
    }
    if (req.method === 'GET' && path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'GET' && path === '/api/files/index.json') {
      return send(res, 200, { artifacts: await folder.list() });
    }
    if (req.method === 'GET' && (m = path.match(/^\/api\/files\/artifacts\/([^/]+)\/index\.html$/))) {
      return send(res, 200, (await folder.read(param(m))).html, TYPES['.html']);
    }
    if ((m = path.match(/^\/api\/data\/([^/]+)$/))) {
      if (req.method === 'GET') {
        const record = await folder.readData(param(m));
        return send(res, 200, record ?? { value: {}, updatedAt: null, device: null });
      }
      if (req.method === 'PUT') {
        if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Use application/json');
        const { value, device, baseUpdatedAt } = await readBody(req);
        return send(res, 200, await folder.writeData(param(m), { value, device, baseUpdatedAt }));
      }
    }
    if (path.startsWith('/api/')) throw new HttpError(404, 'Not found');

    // The app itself.
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (req.method !== 'GET' || !STATIC.has(file)) throw new HttpError(404, 'Not found');
    return send(res, 200, await readFile(join(APP_DIR, file)), TYPES[extname(file)] ?? 'application/octet-stream');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(err => {
      const status = err instanceof HttpError ? err.status : err instanceof NotFound ? 404 : err.message.startsWith('Invalid artifact id') ? 400 : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: err.message });
      else res.end();
    });
  });
  server.on('close', () => {
    watcher.close();
    for (const res of clients) res.end();
  });

  return new Promise(ok => server.listen(port, host, () => ok(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? process.env.ARTIFACTS_DIR;
  if (!root) {
    console.error('Usage: node local/server.mjs <artifacts-folder>   (or set ARTIFACTS_DIR)');
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 8790);
  await startServer({ root, port });
  console.log(`Artifacts home: http://localhost:${port}  (folder: ${resolve(root)})`);
}

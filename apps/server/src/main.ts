import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { createContent, handlers } from '@world/content';
import { loadVersionedBundle } from '@world/content/build';
import { decode, encode, loadMods, type ClientMsg, type GameHost, type ServerMsg } from '@world/shared';
import { AccountError, AccountService, Jwt, RateLimit } from './accounts';
import { TokenAuth } from './auth';
import { writeRegionExport } from './devContent';
import { PgStore } from './pgstore';
import { WorldStore, type Store } from './store';
import { WorldManager } from './worlds';

const PORT = Number(process.env.PORT ?? 8080);
const SEED = Number(process.env.WORLD_SEED ?? 1337);
const DEV = process.env.DEV_MODE === '1' || process.env.NODE_ENV === 'development';
const DATA_DIR = resolve(process.env.DATA_DIR ?? './data');
const CONTENT_DIR = process.env.CONTENT_DIR ? resolve(process.env.CONTENT_DIR) : null;
/** In production the server also serves the built client. */
const CLIENT_DIST = process.env.CLIENT_DIST ? resolve(process.env.CLIENT_DIST) : null;
const MAX_MSG_BYTES = 16 * 1024;
const MAX_MSGS_PER_SEC = 60;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.woff2': 'font/woff2',
};

// SQLite by default; Postgres when DATABASE_URL is set (hosted servers, DESIGN.md §17).
const store: Store = process.env.DATABASE_URL ? await PgStore.open(process.env.DATABASE_URL) : new WorldStore(process.env.DB_FILE ?? join(DATA_DIR, 'worlds.db'));
let secret = process.env.AUTH_SECRET ?? store.meta('auth_secret');
if (!secret) {
  secret = randomBytes(32).toString('hex');
  store.setMeta('auth_secret', secret);
}
// Mod packs (DESIGN.md §12.3): every *.js in MODS_DIR, in name order, sandboxed in QuickJS.
const MODS_DIR = process.env.MODS_DIR ? resolve(process.env.MODS_DIR) : null;
const packs = MODS_DIR && existsSync(MODS_DIR)
  ? readdirSync(MODS_DIR).filter((f) => f.endsWith('.js')).sort().map((f) => ({ id: f.slice(0, -3), source: readFileSync(join(MODS_DIR, f), 'utf8') }))
  : [];
const mods = await loadMods(packs, handlers);
for (const [id, ids] of Object.entries(mods.registered)) console.log(`[mods] ${id}: ${ids.join(', ')}`);
for (const f of mods.failed) console.warn(`[mods] ${f.id} failed to load: ${f.error}`);
// Validate the compiled content on start (DESIGN.md §12.1), not only at build time.
let served;
try {
  served = loadVersionedBundle();
} catch (err) {
  console.error(`[content] ${(err as Error).message}`);
  process.exit(1);
}
const content = createContent(served, mods.handlers);
const accounts = new AccountService(store, new Jwt(secret));
const logins = new RateLimit(10, 60_000);
const worlds = new WorldManager(store, content, new TokenAuth(secret, accounts), { dev: DEV, defaultSeed: SEED });

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, limit = 512 * 1024): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        fail(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

let lastCreate = 0;

async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  // Accounts (DESIGN.md §7.7): register, sign in, who am I.
  if ((url.pathname === '/api/accounts' || url.pathname === '/api/sessions') && req.method === 'POST') {
    if (!logins.allow(req.socket.remoteAddress ?? '?')) return json(res, 429, { error: 'Too many attempts, wait a minute' });
    const body = JSON.parse(await readBody(req, 4096)) as { name?: string; password?: string };
    if (url.pathname === '/api/accounts') {
      try {
        return json(res, 201, accounts.register(String(body.name ?? ''), String(body.password ?? '')));
      } catch (err) {
        if (err instanceof AccountError) return json(res, 400, { error: err.message });
        throw err;
      }
    }
    const s = accounts.login(String(body.name ?? ''), String(body.password ?? ''));
    return s ? json(res, 200, s) : json(res, 401, { error: 'Wrong name or password' });
  }
  if (url.pathname === '/api/me' && req.method === 'GET') {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const a = bearer ? accounts.verify(bearer) : null;
    return a ? json(res, 200, a) : json(res, 401, { error: 'Not signed in' });
  }
  if (url.pathname === '/api/worlds' && req.method === 'GET') return json(res, 200, { worlds: worlds.list(), content: content.db.hash });
  if (url.pathname === '/api/worlds' && req.method === 'POST') {
    if (Date.now() - lastCreate < 2000) return json(res, 429, { error: 'Slow down' });
    lastCreate = Date.now();
    const body = JSON.parse(await readBody(req, 16 * 1024 * 1024)) as { name?: string; seed?: number; save?: Record<string, unknown> };
    try {
      if (body.save) {
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        const a = bearer ? accounts.verify(bearer) : null;
        return json(res, 201, worlds.importSave(String(body.name ?? ''), body.save, a && bearer ? { id: a.id, token: bearer } : undefined));
      }
      return json(res, 201, worlds.create(String(body.name ?? ''), body.seed));
    } catch (err) {
      return json(res, 400, { error: (err as Error).message });
    }
  }
  const hashes = /^\/api\/worlds\/([a-z0-9-]+)\/hashes$/.exec(url.pathname);
  if (hashes && req.method === 'GET') {
    const r = worlds.regionHashes(hashes[1]!);
    return r ? json(res, 200, r) : json(res, 404, { error: 'not found' });
  }
  const del = /^\/api\/worlds\/([a-z0-9-]+)$/.exec(url.pathname);
  if (del && req.method === 'DELETE') {
    if (!DEV) return json(res, 403, { error: 'Deleting worlds needs DEV_MODE=1' });
    return worlds.remove(del[1]!) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'not found' });
  }
  if (url.pathname === '/api/dev/region' && req.method === 'POST') {
    if (!DEV || !CONTENT_DIR) return json(res, 403, { error: 'Content writes need DEV_MODE=1 and CONTENT_DIR' });
    try {
      return json(res, 200, writeRegionExport(CONTENT_DIR, await readBody(req)));
    } catch (err) {
      return json(res, 400, { error: (err as Error).message });
    }
  }
  return json(res, 404, { error: 'not found' });
}

const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/healthz') {
    const list = worlds.list();
    return json(res, 200, { ok: true, worlds: list.length, players: list.reduce((n, w) => n + w.players, 0), content: content.db.hash, dev: DEV });
  }
  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch((err: Error) => json(res, 400, { error: err.message }));
    return;
  }
  if (!CLIENT_DIST) {
    res.writeHead(404).end('Client is served by the Vite dev server in development.');
    return;
  }
  let file = normalize(join(CLIENT_DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(CLIENT_DIST)) {
    res.writeHead(403).end();
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(CLIENT_DIST, 'index.html');
  const ext = extname(file);
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': file.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: MAX_MSG_BYTES });
let connCounter = 0;

wss.on('connection', (ws: WebSocket, req) => {
  const url = new URL(req.url ?? '/ws', 'http://localhost');
  const worldId = url.searchParams.get('world') ?? 'thornwick';
  const host: GameHost | null = worlds.host(worldId);
  if (!host) {
    ws.send(JSON.stringify({ t: 'error', message: `Unknown world '${worldId}'` } satisfies ServerMsg));
    ws.close(4004, 'unknown world');
    return;
  }
  const connId = `c${++connCounter}`;
  let binary = false;
  let windowStart = Date.now();
  let count = 0;
  host.connect(connId, {
    send: (msg) => {
      if (ws.readyState !== ws.OPEN) return;
      if (binary) ws.send(encode(msg), { binary: true });
      else ws.send(JSON.stringify(msg));
    },
    close: (reason) => ws.close(4000, reason),
  });
  ws.on('message', (data: Buffer, isBinary: boolean) => {
    const now = Date.now();
    if (now - windowStart > 1000) {
      windowStart = now;
      count = 0;
    }
    if (++count > MAX_MSGS_PER_SEC) return; // flood guard
    let msg: ClientMsg;
    try {
      msg = (isBinary ? decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) : JSON.parse(data.toString())) as ClientMsg;
    } catch {
      return;
    }
    if (typeof msg !== 'object' || msg === null || typeof msg.t !== 'string') return;
    if (msg.t === 'hello') binary = !!msg.binary;
    host.receive(connId, msg);
  });
  ws.on('close', () => host.disconnect(connId));
  console.log(`[net] ${connId} → ${worldId} (${wss.clients.size} open)`);
});

http.listen(PORT, () => {
  console.log(`[server] content ${content.db.hash} · ${worlds.list().length} world(s) · dev=${DEV}${process.env.DATABASE_URL ? ' · postgres' : ''} · :${PORT}${CLIENT_DIST ? ` serving ${CLIENT_DIST}` : ''}`);
});

const shutdown = (): void => {
  worlds.shutdown();
  // Postgres writes behind: wait for them before exiting.
  void Promise.resolve(store.close()).finally(() => {
    wss.close();
    http.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

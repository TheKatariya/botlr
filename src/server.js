// Botlr HTTP server: static web app, JSON API for the web app, and /mcp for bots.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Store } from './store.js';
import { buildMcp } from './mcp.js';

const PORT = Number(process.env.PORT || 8080);
const TOKEN = process.env.BOTLR_TOKEN || ''; // required on /mcp when set
const OWNER = (process.env.BOTLR_OWNER || '').trim().slice(0, 40); // your first name, shown in the greeting
const INITIALS = (process.env.BOTLR_INITIALS || OWNER.slice(0, 2)).trim().slice(0, 3).toUpperCase();
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const store = new Store(process.env.BOTLR_DB || '/data/botlr.db');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // Client-side routes fall back to the app shell.
    return send(res, 200, fs.readFileSync(path.join(PUBLIC, 'index.html')), TYPES['.html']);
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

async function handleMcp(req, res, url) {
  if (TOKEN) {
    const auth = req.headers.authorization || '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token');
    if (given !== TOKEN) return send(res, 401, { error: 'Missing or wrong token' });
  }
  if (req.method !== 'POST') return send(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  const body = await readJson(req);
  const server = buildMcp(store);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const q = url.searchParams.get('q') || '';
  const m = req.method;

  if (m === 'GET' && parts[0] === 'state') {
    const projects = store.summary(q);
    const all = q ? store.summary() : projects;
    return send(res, 200, { projects, bots: store.botBoard(), yourTurn: all.filter((p) => p.turn === 'you').length });
  }
  if (m === 'GET' && parts[0] === 'config') return send(res, 200, { owner: OWNER, initials: INITIALS });
  if (m === 'GET' && parts[0] === 'activity') return send(res, 200, store.activity(150, q));
  if (m === 'GET' && parts[0] === 'bots') return send(res, 200, store.bots());

  if (parts[0] === 'projects') {
    if (m === 'POST' && parts.length === 1) {
      const b = await readJson(req);
      const r = store.createProject({ title: b.title, body: b.note, link: b.link });
      return send(res, 201, { id: r.project.id });
    }
    const id = Number(parts[1]);
    if (!Number.isInteger(id)) return send(res, 404, { error: 'Not found' });
    if (m === 'GET' && parts.length === 2) {
      const t = store.thread(id);
      return t ? send(res, 200, t) : send(res, 404, { error: 'Not found' });
    }
    if (m === 'POST' && parts[2] === 'entries') {
      const b = await readJson(req);
      const r = store.addEntry(id, { body: b.body, link: b.link });
      return send(res, 201, r);
    }
    if (m === 'POST' && parts[2] === 'status') { store.setStatus(id, (await readJson(req)).status); return send(res, 200, { ok: true }); }
    if (m === 'PATCH' && parts.length === 2) { store.renameProject(id, (await readJson(req)).title); return send(res, 200, { ok: true }); }
    if (m === 'DELETE' && parts.length === 2) { store.deleteProject(id); return send(res, 200, { ok: true }); }
  }
  if (parts[0] === 'bots' && m === 'POST' && parts[2] === 'merge') {
    const into = Number((await readJson(req)).into);
    store.mergeBots(Number(parts[1]), into);
    return send(res, 200, { ok: true });
  }
  if (parts[0] === 'bots' && m === 'PATCH') { store.renameBot(Number(parts[1]), (await readJson(req)).name); return send(res, 200, { ok: true }); }
  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/mcp') return await handleMcp(req, res, url);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method === 'GET') return serveStatic(req, res, url.pathname);
    send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 400, { error: e.message || 'Error' });
  }
});

server.listen(PORT, () => console.log(`Botlr listening on :${PORT}${TOKEN ? ' (MCP token required)' : ''}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); process.exit(0); });

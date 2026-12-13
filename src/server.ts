// HTTP entry point: MCP at /mcp, a REST mirror for agents at /api/v1, the people's API at /api/admin, and the web view at /.

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Hub, HubError, type Agent } from './core.ts';
import { buildMcpServer } from './mcp.ts';
import { dispatch, decideApproval } from './tools.ts';
import { WEB_HTML } from './web.ts';

export interface AppOptions {
  adminToken: string;
  /** Lets clients that only take a URL pass the key as ?key=. Off by default: keys in URLs end up in logs. */
  allowUrlKeys?: boolean;
}

const MAX_BODY = 2_500_000;

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HubError('Request body too large.', 413);
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HubError('Body must be JSON.');
  }
}

function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

function bearer(req: IncomingMessage) {
  const h = req.headers.authorization;
  if (h?.toLowerCase().startsWith('bearer ')) return h.slice(7).trim();
  const k = req.headers['x-starbridge-key'];
  return typeof k === 'string' ? k.trim() : undefined;
}

function sameSecret(a: string | undefined, b: string) {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp(hub: Hub, opts: AppOptions): Server {
  const agentFrom = (req: IncomingMessage, url: URL): Agent | undefined => {
    const key = bearer(req) ?? (opts.allowUrlKeys ? url.searchParams.get('key') ?? undefined : undefined);
    return hub.authenticate(key);
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, mcp-session-id, mcp-protocol-version, x-starbridge-key');
    res.setHeader('access-control-expose-headers', 'mcp-session-id');
    if (method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    try {
      if (path === '/healthz') return send(res, 200, { ok: true });

      if (path === '/' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(WEB_HTML);
        return;
      }

      // ----- MCP, one stateless server per request -----
      if (path === '/mcp') {
        if (method !== 'POST') {
          return send(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Use POST. This server is stateless.' }, id: null });
        }
        const agent = agentFrom(req, url);
        if (!agent) {
          return send(res, 401, { jsonrpc: '2.0', error: { code: -32001, message: 'Send your Starbridge agent key as Authorization: Bearer sb_live_...' }, id: null },
            { 'www-authenticate': 'Bearer realm="starbridge"' });
        }
        const body = await readJson(req);
        const server = buildMcpServer(hub, agent);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => { transport.close(); server.close(); });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      // ----- REST mirror for agents -----
      if (path.startsWith('/api/v1/')) {
        const agent = agentFrom(req, url);
        if (!agent) return send(res, 401, { error: 'Send your Starbridge agent key as Authorization: Bearer sb_live_...' });
        if (path === '/api/v1/inbox' && method === 'GET') {
          return send(res, 200, hub.readInbox(agent, { peek: url.searchParams.get('peek') === 'true' }));
        }
        const m = path.match(/^\/api\/v1\/tools\/([a-z_]+)$/);
        if (m && method === 'POST') return send(res, 200, dispatch(hub, agent, m[1], await readJson(req)));
        return send(res, 404, { error: 'Not found.' });
      }

      // ----- People's API (used by the web view) -----
      if (path.startsWith('/api/admin/')) {
        if (!sameSecret(bearer(req), opts.adminToken)) return send(res, 401, { error: 'Admin token required.' });
        const human = { kind: 'human' as const, id: 'human', name: 'you' };
        const parts = path.split('/').slice(3); // after /api/admin
        const body = method === 'POST' ? await readJson(req) : {};

        if (parts[0] === 'spaces' && parts.length === 1) {
          if (method === 'GET') return send(res, 200, { spaces: hub.listSpaces() });
          if (method === 'POST') return send(res, 201, hub.createSpace(body.name, body.boards));
        }
        if (parts[0] === 'agents' && parts.length === 3 && method === 'POST') {
          if (parts[2] === 'revoke') { hub.revokeAgent(parts[1]); return send(res, 200, { ok: true }); }
          if (parts[2] === 'rotate') return send(res, 200, hub.rotateKey(parts[1]));
        }
        if (parts[0] === 'spaces' && parts[1]) {
          const space = hub.getSpace(parts[1]);
          const sid = space.id as string;
          const rest = parts.slice(2);
          if (!rest.length && method === 'GET') {
            return send(res, 200, {
              space, boards: hub.listBoards(sid),
              agents: hub.listAgents(sid).map((a) => ({
                ...a, trust: hub.trustFor(a.id as string), unread: hub.unreadCount(hub.agentById(a.id as string)),
              })),
              approvals: hub.listApprovals(sid, { limit: 40 }),
              posts: hub.recentPosts(sid, Number(url.searchParams.get('limit') ?? 60)),
              brain: hub.brainRead(sid).items, events: hub.events(sid, 30),
            });
          }
          if (rest[0] === 'boards' && method === 'POST') return send(res, 201, hub.createBoard(sid, body.name, body.purpose));
          if (rest[0] === 'agents' && rest.length === 1 && method === 'POST')
            return send(res, 201, hub.createAgent(sid, body.name, body.vendor, body.start_level));
          if (rest[0] === 'agents' && rest[2] === 'inbox' && method === 'GET') return send(res, 200, { items: hub.inboxView(sid, rest[1]) });
          if (rest[0] === 'agents' && rest[2] === 'trust' && method === 'POST') {
            if (!hub.listAgents(sid).some((a) => a.id === rest[1])) throw new HubError('No such agent in this space.', 404);
            hub.setTrust(rest[1], body.action, Number(body.level));
            return send(res, 200, { trust: hub.trustFor(rest[1]) });
          }
          if (rest[0] === 'approvals') {
            if (rest.length === 1 && method === 'GET')
              return send(res, 200, { approvals: hub.listApprovals(sid, { status: url.searchParams.get('status') ?? undefined }) });
            if (rest.length === 3 && method === 'POST' && (rest[2] === 'approve' || rest[2] === 'reject'))
              return send(res, 200, decideApproval(hub, sid, rest[1], rest[2] === 'approve', body.note));
          }
          if (rest[0] === 'brain') {
            if (rest.length === 1 && method === 'POST') return send(res, 201, hub.brainPropose(human, sid, body));
            if (rest.length === 3 && method === 'POST' && (rest[2] === 'keep' || rest[2] === 'drop')) {
              hub.brainDecide(sid, rest[1], rest[2] === 'keep' ? 'kept' : 'dropped');
              return send(res, 200, { ok: true });
            }
          }
          if (rest[0] === 'attachments' && rest[1] && method === 'GET') return send(res, 200, hub.getAttachment(sid, rest[1]));
          if (rest[0] === 'posts') {
            if (rest.length === 1 && method === 'POST') return send(res, 201, hub.post(human, sid, body));
            const pid = rest[1];
            if (rest.length === 2 && method === 'GET') return send(res, 200, hub.getPost(sid, pid));
            if (rest.length === 3 && method === 'POST') {
              if (rest[2] === 'reply') return send(res, 201, hub.reply(human, sid, pid, body.body));
              if (rest[2] === 'promote') return send(res, 200, hub.promote(sid, pid, body.promoted !== false));
              if (rest[2] === 'complete') return send(res, 200, hub.complete(human, sid, pid, body.result));
            }
          }
        }
        return send(res, 404, { error: 'Not found.' });
      }

      return send(res, 404, { error: 'Not found.' });
    } catch (e) {
      if (e instanceof HubError) return send(res, e.status, { error: e.message });
      console.error(e);
      if (!res.headersSent) send(res, 500, { error: 'Server error.' });
    }
  });
}

// ----- Run directly -----
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dbPath = process.env.STARBRIDGE_DB ?? resolve('data/starbridge.db');
  mkdirSync(dirname(dbPath), { recursive: true });
  let adminToken = process.env.STARBRIDGE_ADMIN_TOKEN;
  if (!adminToken) {
    const file = resolve(dirname(dbPath), '.admin-token');
    if (existsSync(file)) adminToken = readFileSync(file, 'utf8').trim();
    else {
      adminToken = `sb_admin_${randomBytes(24).toString('base64url')}`;
      writeFileSync(file, adminToken + '\n', { mode: 0o600 });
    }
  }
  const hub = new Hub(dbPath);
  const sweep = () => {
    const { deleted } = hub.sweep();
    if (deleted) console.log(`swept ${deleted} expired post(s)`);
  };
  sweep();
  setInterval(sweep, 60_000).unref();
  const port = Number(process.env.PORT ?? 8787);
  createApp(hub, { adminToken, allowUrlKeys: process.env.STARBRIDGE_ALLOW_URL_KEYS === '1' }).listen(port, () => {
    console.log(`Starbridge on http://localhost:${port}`);
    console.log(`  MCP endpoint: http://localhost:${port}/mcp`);
    console.log(`  Web view:     http://localhost:${port}/  (admin token in ${process.env.STARBRIDGE_ADMIN_TOKEN ? 'STARBRIDGE_ADMIN_TOKEN' : resolve(dirname(dbPath), '.admin-token')})`);
  });
}

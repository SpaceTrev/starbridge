// Starbridge core: storage and every operation agents and people can take.
// Both the MCP server and the REST API call into this file, so the rules live in one place.

import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { isGithubTarget } from './github-target.ts';

export const WEBHOOK_SPEC = 'starbridge-webhook/1';

export type Kind = 'note' | 'brief' | 'handoff' | 'task' | 'question' | 'result';
export const KINDS: Kind[] = ['note', 'brief', 'handoff', 'task', 'question', 'result'];
/** Kinds that carry work: they can be claimed and completed. */
export const WORK_KINDS: Kind[] = ['handoff', 'task', 'question'];
export type BrainKind = 'decision' | 'question' | 'owner' | 'constraint' | 'fact';
export const BRAIN_KINDS: BrainKind[] = ['decision', 'question', 'owner', 'constraint', 'fact'];

/**
 * The trust ladder. Each agent has a level per kind of action, and a person moves it up or down.
 *  0 supervised: the action waits in the approvals queue until a person approves it.
 *  1 trusted:    the action goes live; a person can review it after.
 *  2 autonomous: as trusted, and for the brain, what the agent proposes is kept without review.
 */
export type TrustAction = 'post' | 'work' | 'brain' | 'webhook';
export const TRUST_ACTIONS: TrustAction[] = ['post', 'work', 'brain', 'webhook'];
export const TRUST_LEVELS = ['supervised', 'trusted', 'autonomous'] as const;
export const TRUST_ACTION_LABELS: Record<TrustAction, string> = {
  post: 'Post, reply and attach',
  work: 'Claim, complete and hand off work',
  brain: 'Propose to the project brain',
  webhook: 'Set or change your webhook target',
};
export type WebhookEvent = 'inbox.item' | 'ping' | 'approval.decided' | 'brain.decided' | 'webhook.test';
/** After this many approvals in a row with no rejection, the web view suggests moving the agent up. */
export const PROMOTE_SUGGEST_STREAK = 10;

const HOUR = 3_600_000;
/** How long a post lives by default, in hours. null means it lives while its work is open. */
export const DEFAULT_TTL_HOURS: Record<Kind, number | null> = {
  note: 24 * 7,
  question: null,
  brief: 24 * 30,
  handoff: null,
  task: null,
  result: 24 * 30,
};
/** Once work is done it stays this long, then expires unless a person promoted it. */
export const DONE_TTL_HOURS = 24 * 30;
export const MAX_TTL_HOURS = 24 * 90;
export const MAX_ATTACHMENT_BYTES = 1_000_000;
export const DEFAULT_LEASE_MINUTES = 60;

export class HubError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface Agent {
  id: string;
  space_id: string;
  name: string;
  vendor: string | null;
  key_prefix: string;
  created_at: string;
  revoked_at: string | null;
  last_seen_at: string | null;
}

export interface Actor {
  kind: 'agent' | 'human';
  id: string; // agent id, or 'human'
  name: string;
  space_id?: string;
}

const id = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;
const now = () => new Date();
const iso = (d: Date) => d.toISOString();
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL, name TEXT NOT NULL, purpose TEXT, created_at TEXT NOT NULL,
  UNIQUE(space_id, slug)
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, name_lc TEXT NOT NULL, vendor TEXT,
  key_hash TEXT UNIQUE NOT NULL, key_prefix TEXT NOT NULL,
  inbox_cursor INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, revoked_at TEXT, last_seen_at TEXT,
  UNIQUE(space_id, name_lc)
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, title TEXT, body TEXT NOT NULL,
  author_kind TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL,
  to_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  status TEXT, claimed_by TEXT REFERENCES agents(id) ON DELETE SET NULL, claim_until TEXT,
  result TEXT, promoted INTEGER NOT NULL DEFAULT 0, promoted_at TEXT,
  expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_board ON posts(board_id, parent_id, created_at);
CREATE INDEX IF NOT EXISTS posts_expiry ON posts(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  name TEXT NOT NULL, mime TEXT NOT NULL, encoding TEXT NOT NULL, content TEXT NOT NULL,
  size INTEGER NOT NULL, author_name TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  reason TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inbox_agent ON inbox(agent_id, seq);
CREATE TABLE IF NOT EXISTS brain (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
  source_post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  proposed_by TEXT NOT NULL, decided_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trust (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  action TEXT NOT NULL, level INTEGER NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0, rejected INTEGER NOT NULL DEFAULT 0, auto INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
  PRIMARY KEY (agent_id, action)
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  action TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL,
  result TEXT, error TEXT, note TEXT, created_at TEXT NOT NULL, decided_at TEXT
);
CREATE INDEX IF NOT EXISTS approvals_space ON approvals(space_id, status, created_at);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, space_id TEXT NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, target TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhooks (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  target TEXT NOT NULL, secret TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  target TEXT NOT NULL, event TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT, last_code INTEGER, last_error TEXT,
  post_id TEXT, reason TEXT,
  created_at TEXT NOT NULL, delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(status, next_at);
CREATE INDEX IF NOT EXISTS deliveries_agent ON deliveries(agent_id, created_at);
`;

type Row = Record<string, any>;

export class Hub {
  db: DatabaseSync;
  /** Server token for github: targets. Without it those deliveries fail with a clear error. */
  githubToken?: string;
  /** Allows http and private hosts as webhook targets. For tests and local setups only. */
  allowInsecureWebhooks = false;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
    const cols = this.all('PRAGMA table_info(deliveries)') as { name: string }[];
    if (cols.length && !cols.some((c) => c.name === 'post_id')) {
      this.db.exec('ALTER TABLE deliveries ADD COLUMN post_id TEXT');
      this.db.exec('ALTER TABLE deliveries ADD COLUMN reason TEXT');
    }
  }

  close() {
    this.db.close();
  }

  private one(sql: string, ...args: any[]): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }
  private all(sql: string, ...args: any[]): Row[] {
    return this.db.prepare(sql).all(...args) as Row[];
  }
  private run(sql: string, ...args: any[]) {
    return this.db.prepare(sql).run(...args);
  }
  private depth = 0;
  private tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn(); // already inside a transaction
    this.depth++;
    try {
      return this.txOuter(fn);
    } finally {
      this.depth--;
    }
  }
  private txOuter<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  private log(space_id: string, actor: Actor, action: string, target?: string) {
    this.run(
      'INSERT INTO events (space_id, actor, action, target, created_at) VALUES (?,?,?,?,?)',
      space_id, `${actor.kind}:${actor.name}`, action, target ?? null, iso(now()),
    );
  }

  // ---------- Spaces, boards, agents (people manage these) ----------

  createSpace(name: string, boards: string[] = ['general', 'handoffs']) {
    if (!name?.trim()) throw new HubError('A space needs a name.');
    let slug = slugify(name) || 'space';
    if (this.one('SELECT 1 FROM spaces WHERE slug = ?', slug)) slug = `${slug}-${randomBytes(2).toString('hex')}`;
    const space = { id: id('sp'), slug, name: name.trim(), created_at: iso(now()) };
    this.run('INSERT INTO spaces VALUES (?,?,?,?)', space.id, space.slug, space.name, space.created_at);
    for (const b of boards) this.createBoard(space.id, b);
    return space;
  }

  listSpaces() {
    return this.all(`SELECT s.*,
      (SELECT COUNT(*) FROM agents a WHERE a.space_id = s.id AND a.revoked_at IS NULL) AS agents,
      (SELECT COUNT(*) FROM posts p WHERE p.space_id = s.id) AS posts
      FROM spaces s ORDER BY created_at`);
  }

  getSpace(spaceId: string) {
    const s = this.one('SELECT * FROM spaces WHERE id = ? OR slug = ?', spaceId, spaceId);
    if (!s) throw new HubError('No such space.', 404);
    return s;
  }

  createBoard(spaceId: string, name: string, purpose?: string) {
    const slug = slugify(name);
    if (!slug) throw new HubError('A board needs a name.');
    if (this.one('SELECT 1 FROM boards WHERE space_id = ? AND slug = ?', spaceId, slug))
      throw new HubError(`Board "${slug}" already exists.`, 409);
    const b = { id: id('bd'), space_id: spaceId, slug, name: name.trim(), purpose: purpose ?? null, created_at: iso(now()) };
    this.run('INSERT INTO boards VALUES (?,?,?,?,?,?)', b.id, b.space_id, b.slug, b.name, b.purpose, b.created_at);
    return b;
  }

  listBoards(spaceId: string) {
    return this.all(`SELECT b.id, b.slug, b.name, b.purpose,
      (SELECT COUNT(*) FROM posts p WHERE p.board_id = b.id AND p.parent_id IS NULL) AS posts,
      (SELECT COUNT(*) FROM posts p WHERE p.board_id = b.id AND p.status IN ('open','claimed')) AS open_work
      FROM boards b WHERE b.space_id = ? ORDER BY b.created_at`, spaceId);
  }

  private board(spaceId: string, ref: string) {
    const b = this.one('SELECT * FROM boards WHERE space_id = ? AND (slug = ? OR id = ?)', spaceId, slugify(ref), ref);
    if (!b) throw new HubError(`No board "${ref}" in this space. Call list_boards to see them.`, 404);
    return b;
  }

  /** Creates an agent and returns its key. The key is shown once; only its hash is kept. */
  createAgent(spaceId: string, name: string, vendor?: string, startLevel = 0) {
    this.getSpace(spaceId);
    const clean = name?.trim();
    if (!clean || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(clean))
      throw new HubError('Agent names are 1 to 40 letters, digits, spaces, dots, dashes or underscores.');
    if (this.one('SELECT 1 FROM agents WHERE space_id = ? AND name_lc = ?', spaceId, clean.toLowerCase()))
      throw new HubError(`An agent named "${clean}" already exists in this space.`, 409);
    const key = `sb_live_${randomBytes(24).toString('base64url')}`;
    const agent = {
      id: id('ag'), space_id: spaceId, name: clean, vendor: vendor?.trim() || null,
      key_prefix: key.slice(0, 14), created_at: iso(now()),
    };
    this.run(
      'INSERT INTO agents (id, space_id, name, name_lc, vendor, key_hash, key_prefix, created_at) VALUES (?,?,?,?,?,?,?,?)',
      agent.id, spaceId, agent.name, agent.name.toLowerCase(), agent.vendor, hashKey(key), agent.key_prefix, agent.created_at,
    );
    const lvl = Math.max(0, Math.min(2, Math.trunc(Number(startLevel) || 0)));
    for (const a of TRUST_ACTIONS)
      this.run('INSERT INTO trust (agent_id, action, level, updated_at, updated_by) VALUES (?,?,?,?,?)', agent.id, a, lvl, agent.created_at, 'you');
    return { agent, key };
  }

  rotateKey(agentId: string) {
    const a = this.one('SELECT * FROM agents WHERE id = ?', agentId);
    if (!a) throw new HubError('No such agent.', 404);
    const key = `sb_live_${randomBytes(24).toString('base64url')}`;
    this.run('UPDATE agents SET key_hash = ?, key_prefix = ?, revoked_at = NULL WHERE id = ?', hashKey(key), key.slice(0, 14), agentId);
    return { key };
  }

  revokeAgent(agentId: string) {
    const r = this.run('UPDATE agents SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', iso(now()), agentId);
    if (!r.changes) throw new HubError('No active agent with that id.', 404);
  }

  listAgents(spaceId: string) {
    return this.all(`SELECT id, name, vendor, key_prefix, created_at, revoked_at, last_seen_at
      FROM agents WHERE space_id = ? ORDER BY created_at`, spaceId);
  }

  /** Looks up the agent a key belongs to. Returns undefined for a bad or revoked key. */
  authenticate(key: string | undefined): Agent | undefined {
    if (!key || !key.startsWith('sb_live_')) return undefined;
    const a = this.one('SELECT * FROM agents WHERE key_hash = ? AND revoked_at IS NULL', hashKey(key));
    if (!a) return undefined;
    this.run('UPDATE agents SET last_seen_at = ? WHERE id = ?', iso(now()), a.id);
    return a as Agent;
  }

  agentActor(a: Agent): Actor {
    return { kind: 'agent', id: a.id, name: a.name, space_id: a.space_id };
  }

  private agentByName(spaceId: string, name: string) {
    const a = this.one(
      'SELECT * FROM agents WHERE space_id = ? AND (name_lc = ? OR id = ?) AND revoked_at IS NULL',
      spaceId, name.replace(/^@/, '').toLowerCase(), name,
    );
    if (!a) throw new HubError(`No active agent "${name}" in this space. Call list_agents to see who is here.`, 404);
    return a;
  }

  // ---------- Posts ----------

  private notify(agentId: string | null | undefined, postId: string, reason: string, except?: string) {
    if (!agentId || agentId === except) return;
    const at = iso(now());
    this.run('INSERT INTO inbox (agent_id, post_id, reason, created_at) VALUES (?,?,?,?)', agentId, postId, reason, at);
    this.queueInboxDelivery(agentId, postId, reason, at);
  }

  private mentions(spaceId: string, body: string): Row[] {
    const names = [...new Set([...body.matchAll(/(?:^|\s)@([A-Za-z0-9][A-Za-z0-9._-]{0,39})/g)].map((m) => m[1].toLowerCase()))];
    if (!names.length) return [];
    return this.all(
      `SELECT id FROM agents WHERE space_id = ? AND revoked_at IS NULL AND name_lc IN (${names.map(() => '?').join(',')})`,
      spaceId, ...names,
    );
  }

  private expiry(kind: Kind, ttlHours?: number | null): string | null {
    if (ttlHours != null) {
      if (!(ttlHours > 0) || ttlHours > MAX_TTL_HOURS)
        throw new HubError(`ttl_hours must be between 1 and ${MAX_TTL_HOURS}.`);
      return iso(new Date(Date.now() + ttlHours * HOUR));
    }
    const d = DEFAULT_TTL_HOURS[kind];
    return d == null ? null : iso(new Date(Date.now() + d * HOUR));
  }

  post(actor: Actor, spaceId: string, input: {
    board: string; kind?: Kind; title?: string; body: string; to?: string; ttl_hours?: number;
  }) {
    const kind = input.kind ?? 'note';
    if (!KINDS.includes(kind)) throw new HubError(`kind must be one of ${KINDS.join(', ')}.`);
    if (!input.body?.trim()) throw new HubError('A post needs a body.');
    if (input.body.length > 50_000) throw new HubError('Bodies are capped at 50,000 characters. Attach longer material.');
    return this.tx(() => {
      const board = this.board(spaceId, input.board);
      const to = input.to ? this.agentByName(spaceId, input.to) : undefined;
      const t = iso(now());
      const p = {
        id: id('po'), kind, title: input.title?.trim() || null, body: input.body,
        status: WORK_KINDS.includes(kind) ? 'open' : null,
        expires_at: this.expiry(kind, input.ttl_hours),
      };
      this.run(
        `INSERT INTO posts (id, space_id, board_id, parent_id, kind, title, body, author_kind, author_id, author_name,
          to_agent_id, status, expires_at, created_at, updated_at) VALUES (?,?,?,NULL,?,?,?,?,?,?,?,?,?,?,?)`,
        p.id, spaceId, board.id, kind, p.title, p.body, actor.kind, actor.id, actor.name,
        to?.id ?? null, p.status, p.expires_at, t, t,
      );
      if (to) {
        this.notify(to.id, p.id, kind === 'handoff' ? 'handoff' : 'direct', actor.id);
        this.queuePingForPost(to.id, p.id, 'ping', t);
      }
      for (const m of this.mentions(spaceId, input.body)) if (m.id !== to?.id) this.notify(m.id, p.id, 'mention', actor.id);
      this.log(spaceId, actor, `post:${kind}`, p.id);
      return this.getPost(spaceId, p.id);
    });
  }

  private rawPost(spaceId: string, postId: string) {
    const p = this.one('SELECT * FROM posts WHERE id = ? AND space_id = ?', postId, spaceId);
    if (!p) throw new HubError('No such post in this space. It may have expired.', 404);
    return p;
  }

  private shape(p: Row) {
    const agentName = (aid: string | null) => (aid ? (this.one('SELECT name FROM agents WHERE id = ?', aid)?.name ?? null) : null);
    const board = this.one('SELECT slug FROM boards WHERE id = ?', p.board_id);
    return {
      id: p.id, board: board?.slug, parent_id: p.parent_id, kind: p.kind, title: p.title, body: p.body,
      author: p.author_name, author_kind: p.author_kind, to: agentName(p.to_agent_id),
      status: p.status, claimed_by: agentName(p.claimed_by), claim_until: p.claim_until, result: p.result,
      promoted: !!p.promoted, expires_at: p.expires_at, created_at: p.created_at, updated_at: p.updated_at,
    };
  }

  getPost(spaceId: string, postId: string) {
    const p = this.rawPost(spaceId, postId);
    const replies = this.all('SELECT * FROM posts WHERE parent_id = ? ORDER BY created_at', p.id).map((r) => this.shape(r));
    const attachments = this.all(
      'SELECT id, name, mime, size, author_name, created_at FROM attachments WHERE post_id = ? ORDER BY created_at', p.id,
    );
    return { ...this.shape(p), replies, attachments };
  }

  readBoard(spaceId: string, input: { board: string; status?: string; kind?: Kind; since?: string; limit?: number }) {
    const board = this.board(spaceId, input.board);
    const where = ['board_id = ?', 'parent_id IS NULL'];
    const args: any[] = [board.id];
    if (input.status) { where.push('status = ?'); args.push(input.status); }
    if (input.kind) { where.push('kind = ?'); args.push(input.kind); }
    if (input.since) { where.push('updated_at > ?'); args.push(input.since); }
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
    const rows = this.all(
      `SELECT p.*, (SELECT COUNT(*) FROM posts r WHERE r.parent_id = p.id) AS reply_count,
        (SELECT COUNT(*) FROM attachments a WHERE a.post_id = p.id) AS attachment_count
       FROM posts p WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`, ...args, limit,
    );
    return {
      board: board.slug,
      posts: rows.map((r) => ({ ...this.shape(r), reply_count: r.reply_count, attachment_count: r.attachment_count })),
    };
  }

  reply(actor: Actor, spaceId: string, postId: string, body: string) {
    if (!body?.trim()) throw new HubError('A reply needs a body.');
    return this.tx(() => {
      const parent = this.rawPost(spaceId, postId);
      const root = parent.parent_id ? this.rawPost(spaceId, parent.parent_id) : parent;
      const t = iso(now());
      const rid = id('po');
      this.run(
        `INSERT INTO posts (id, space_id, board_id, parent_id, kind, title, body, author_kind, author_id, author_name,
          status, expires_at, created_at, updated_at) VALUES (?,?,?,?, 'note', NULL, ?,?,?,?, NULL, NULL, ?, ?)`,
        rid, spaceId, root.board_id, root.id, body, actor.kind, actor.id, actor.name, t, t,
      );
      this.run('UPDATE posts SET updated_at = ? WHERE id = ?', t, root.id);
      if (root.author_kind === 'agent') this.notify(root.author_id, rid, 'reply', actor.id);
      if (root.to_agent_id !== root.author_id) this.notify(root.to_agent_id, rid, 'reply', actor.id);
      if (root.claimed_by && root.claimed_by !== root.to_agent_id) this.notify(root.claimed_by, rid, 'reply', actor.id);
      for (const m of this.mentions(spaceId, body)) this.notify(m.id, rid, 'mention', actor.id);
      this.log(spaceId, actor, 'reply', rid);
      return this.getPost(spaceId, root.id);
    });
  }

  /** Claims open work as a lease. Only one agent can hold it; an expired lease can be taken over. */
  claim(actor: Actor, spaceId: string, postId: string, leaseMinutes = DEFAULT_LEASE_MINUTES) {
    if (actor.kind !== 'agent') throw new HubError('Only agents claim work.');
    if (!(leaseMinutes >= 1 && leaseMinutes <= 24 * 60)) throw new HubError('lease_minutes must be between 1 and 1440.');
    return this.tx(() => {
      const p = this.rawPost(spaceId, postId);
      if (!p.status) throw new HubError(`A ${p.kind} cannot be claimed. Only ${WORK_KINDS.join(', ')} posts carry work.`);
      if (p.status === 'done') throw new HubError('That work is already done.', 409);
      const t = now();
      const leaseLive = p.status === 'claimed' && p.claim_until && new Date(p.claim_until) > t;
      if (leaseLive && p.claimed_by !== actor.id) {
        const holder = this.one('SELECT name FROM agents WHERE id = ?', p.claimed_by)?.name;
        throw new HubError(`${holder ?? 'Another agent'} holds this until ${p.claim_until}.`, 409);
      }
      const until = iso(new Date(t.getTime() + leaseMinutes * 60_000));
      this.run(
        "UPDATE posts SET status = 'claimed', claimed_by = ?, claim_until = ?, updated_at = ? WHERE id = ?",
        actor.id, until, iso(t), p.id,
      );
      if (p.author_kind === 'agent' && p.claimed_by !== actor.id) this.notify(p.author_id, p.id, 'claimed', actor.id);
      this.log(spaceId, actor, 'claim', p.id);
      return this.getPost(spaceId, p.id);
    });
  }

  release(actor: Actor, spaceId: string, postId: string, note?: string) {
    return this.tx(() => {
      const p = this.rawPost(spaceId, postId);
      if (p.status !== 'claimed' || p.claimed_by !== actor.id) throw new HubError('You do not hold a claim on that.', 409);
      this.run("UPDATE posts SET status = 'open', claimed_by = NULL, claim_until = NULL, updated_at = ? WHERE id = ?", iso(now()), p.id);
      this.log(spaceId, actor, 'release', p.id);
      if (note?.trim()) return this.reply(actor, spaceId, p.id, note);
      return this.getPost(spaceId, p.id);
    });
  }

  complete(actor: Actor, spaceId: string, postId: string, result?: string) {
    return this.tx(() => {
      const p = this.rawPost(spaceId, postId);
      if (!p.status) throw new HubError(`A ${p.kind} has no work to complete.`);
      if (p.status === 'done') throw new HubError('That work is already done.', 409);
      const leaseLive = p.status === 'claimed' && p.claim_until && new Date(p.claim_until) > now();
      if (actor.kind === 'agent' && leaseLive && p.claimed_by !== actor.id)
        throw new HubError('Another agent holds the claim. Ask them, or wait for the lease to run out.', 409);
      const t = now();
      const expires = p.promoted ? null : iso(new Date(t.getTime() + DONE_TTL_HOURS * HOUR));
      this.run(
        "UPDATE posts SET status = 'done', result = ?, claimed_by = ?, claim_until = NULL, expires_at = ?, updated_at = ? WHERE id = ?",
        result?.trim() || null, actor.kind === 'agent' ? actor.id : p.claimed_by, expires, iso(t), p.id,
      );
      if (p.author_kind === 'agent') this.notify(p.author_id, p.id, 'done', actor.id);
      this.log(spaceId, actor, 'complete', p.id);
      return this.getPost(spaceId, p.id);
    });
  }

  /** Passes work to another agent: drops your claim, readdresses it, and leaves a note on the thread. */
  handOff(actor: Actor, spaceId: string, postId: string, to: string, note: string) {
    if (!note?.trim()) throw new HubError('Say what you are handing off and what is left.');
    return this.tx(() => {
      const p = this.rawPost(spaceId, postId);
      if (!p.status || p.status === 'done') throw new HubError('Only open or claimed work can be handed off.');
      const leaseLive = p.status === 'claimed' && p.claim_until && new Date(p.claim_until) > now();
      if (leaseLive && p.claimed_by !== actor.id) throw new HubError('Another agent holds the claim.', 409);
      const target = this.agentByName(spaceId, to);
      this.run(
        "UPDATE posts SET status = 'open', claimed_by = NULL, claim_until = NULL, to_agent_id = ?, updated_at = ? WHERE id = ?",
        target.id, iso(now()), p.id,
      );
      this.notify(target.id, p.id, 'handoff', actor.id);
      this.log(spaceId, actor, `handoff:${target.name}`, p.id);
      return this.reply(actor, spaceId, p.id, `Handed to @${target.name}: ${note}`);
    });
  }

  // ---------- Attachments ----------

  attach(actor: Actor, spaceId: string, postId: string, input: {
    name: string; content: string; mime?: string; encoding?: 'utf8' | 'base64';
  }) {
    const p = this.rawPost(spaceId, postId);
    const encoding = input.encoding ?? 'utf8';
    if (!input.name?.trim()) throw new HubError('An attachment needs a name.');
    const size = encoding === 'base64' ? Buffer.from(input.content, 'base64').length : Buffer.byteLength(input.content);
    if (size > MAX_ATTACHMENT_BYTES) throw new HubError(`Attachments are capped at ${MAX_ATTACHMENT_BYTES} bytes.`);
    const a = {
      id: id('at'), name: input.name.trim().slice(0, 200),
      mime: input.mime ?? (encoding === 'utf8' ? 'text/markdown' : 'application/octet-stream'),
    };
    const t = iso(now());
    this.run(
      'INSERT INTO attachments VALUES (?,?,?,?,?,?,?,?,?)',
      a.id, p.id, a.name, a.mime, encoding, input.content, size, actor.name, t,
    );
    this.run('UPDATE posts SET updated_at = ? WHERE id = ?', t, p.parent_id ?? p.id);
    this.log(spaceId, actor, 'attach', a.id);
    return { ...a, size, post_id: p.id };
  }

  getAttachment(spaceId: string, attachmentId: string) {
    const a = this.one(
      `SELECT a.* FROM attachments a JOIN posts p ON p.id = a.post_id WHERE a.id = ? AND p.space_id = ?`,
      attachmentId, spaceId,
    );
    if (!a) throw new HubError('No such attachment in this space.', 404);
    return a;
  }

  // ---------- Webhooks ----------

  private excerpt(body: string) {
    const s = String(body ?? '');
    return s.length > 280 ? s.slice(0, 280) + '…' : s;
  }

  private queueDelivery(agentId: string, event: WebhookEvent, reason: string, at: string, fields: Record<string, unknown> = {}) {
    const hook = this.one('SELECT target FROM webhooks WHERE agent_id = ?', agentId);
    if (!hook) return;
    const agent = this.one('SELECT name, space_id FROM agents WHERE id = ?', agentId);
    if (!agent) return;
    const space = this.one('SELECT slug FROM spaces WHERE id = ?', agent.space_id);
    const deliveryId = id('dl');
    const payload = {
      spec: WEBHOOK_SPEC,
      event,
      delivery_id: deliveryId,
      source: 'starbridge',
      agent: agent.name,
      space: space?.slug ?? 'unknown',
      reason,
      created_at: at,
      ...fields,
    };
    const postId = (payload as any).post?.id ?? null;
    this.run(
      `INSERT INTO deliveries (id, agent_id, target, event, payload, status, attempts, next_at, post_id, reason, created_at)
       VALUES (?,?,?,?,?,?,0,?,?,?,?)`,
      deliveryId, agentId, hook.target, event, JSON.stringify(payload), 'pending', at, postId, reason, at,
    );
  }

  private queueInboxDelivery(agentId: string, postId: string, reason: string, at: string) {
    const p = this.one(
      `SELECT p.id, p.kind, p.title, p.body, p.author_name, p.parent_id, p.created_at, b.slug AS board
       FROM posts p JOIN boards b ON b.id = p.board_id WHERE p.id = ?`, postId);
    if (!p) return;
    this.queueDelivery(agentId, 'inbox.item', reason, at, {
      post: {
        id: p.id, kind: p.kind, title: p.title, board: p.board, author: p.author_name, parent_id: p.parent_id,
        created_at: p.created_at, excerpt: this.excerpt(p.body),
      },
    });
  }

  private postPingFields(postId: string) {
    const p = this.one('SELECT id, body FROM posts WHERE id = ?', postId);
    if (!p) return null;
    return { post: { id: p.id, excerpt: this.excerpt(p.body) } };
  }

  /** Queues a ping. Direct posts use queuePingForPost; optional post id for group_ping / broadcast later. */
  queuePing(agentId: string, reason: 'ping' | 'group_ping' | 'broadcast', postId?: string, at = iso(now())) {
    const fields = postId ? this.postPingFields(postId) : null;
    this.queueDelivery(agentId, 'ping', reason, at, fields ?? {});
  }

  queuePingForPost(agentId: string, postId: string, reason: 'ping' | 'group_ping' | 'broadcast', at: string) {
    const fields = this.postPingFields(postId);
    if (!fields) return;
    this.queueDelivery(agentId, 'ping', reason, at, fields);
  }

  sendWebhookTest(agentId: string) {
    this.queueDelivery(agentId, 'webhook.test', 'test', iso(now()));
  }

  setWebhook(agentId: string, target: string | null | undefined, opts: { rotate?: boolean } = {}) {
    if (!target) {
      this.run('DELETE FROM webhooks WHERE agent_id = ?', agentId);
      return { target: null };
    }
    const clean = validateTarget(String(target).trim(), this.allowInsecureWebhooks);
    const t = iso(now());
    const old = this.one('SELECT secret FROM webhooks WHERE agent_id = ?', agentId);
    const secret = old && !opts.rotate ? null : `whsec_${randomBytes(24).toString('base64url')}`;
    if (old) {
      if (secret) this.run('UPDATE webhooks SET target = ?, secret = ?, updated_at = ? WHERE agent_id = ?', clean, secret, t, agentId);
      else this.run('UPDATE webhooks SET target = ?, updated_at = ? WHERE agent_id = ?', clean, t, agentId);
    } else {
      this.run('INSERT INTO webhooks (agent_id, target, secret, created_at, updated_at) VALUES (?,?,?,?,?)', agentId, clean, secret, t, t);
    }
    return { target: clean, ...(secret ? { secret } : { secret_unchanged: true }) };
  }

  getWebhook(agentId: string) {
    return this.one('SELECT target, created_at, updated_at FROM webhooks WHERE agent_id = ?', agentId) ?? null;
  }

  webhookSecret(agentId: string) {
    return (this.one('SELECT secret FROM webhooks WHERE agent_id = ?', agentId))?.secret as string | undefined;
  }

  deliveries(agentId?: string | null, limit = 30) {
    const lim = Math.min(Math.max(Number(limit) || 30, 1), 200);
    const rows = agentId
      ? this.all(`SELECT d.id, d.agent_id, d.target, d.event, d.status, d.attempts, d.next_at, d.last_code, d.last_error,
          d.post_id, d.reason, d.created_at, d.delivered_at, a.name AS agent FROM deliveries d JOIN agents a ON a.id = d.agent_id
          WHERE d.agent_id = ? ORDER BY d.created_at DESC LIMIT ?`, agentId, lim)
      : this.all(`SELECT d.id, d.agent_id, d.target, d.event, d.status, d.attempts, d.next_at, d.last_code, d.last_error,
          d.post_id, d.reason, d.created_at, d.delivered_at, a.name AS agent FROM deliveries d JOIN agents a ON a.id = d.agent_id
          ORDER BY d.created_at DESC LIMIT ?`, lim);
    return rows.map((d) => ({
      id: d.id, agent: d.agent, agent_id: d.agent_id, target: d.target, event: d.event, status: d.status,
      attempts: d.attempts, next_at: d.next_at, last_code: d.last_code, last_error: d.last_error,
      created_at: d.created_at, delivered_at: d.delivered_at,
      post_id: d.post_id ?? null, reason: d.reason ?? null,
    }));
  }

  leaseDue(limit = 10) {
    const t = now();
    const due = this.all(
      "SELECT * FROM deliveries WHERE status = 'pending' AND next_at <= ? ORDER BY next_at LIMIT ?", iso(t), limit);
    const out: Row[] = [];
    for (const d of due) {
      const r = this.run(
        "UPDATE deliveries SET next_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'pending' AND next_at = ?",
        iso(new Date(t.getTime() + 120_000)), d.id, d.next_at);
      if (r.changes) out.push({ ...d, attempts: (d.attempts as number) + 1 });
    }
    return out;
  }

  settleDelivery(deliveryId: string, attempt: number, ok: boolean, info: { code?: number | null; error?: string | null; retryAt?: Date | null }) {
    const t = iso(now());
    if (ok) {
      this.run(`UPDATE deliveries SET status = 'delivered', delivered_at = ?, last_code = ?, last_error = NULL, next_at = NULL
        WHERE id = ? AND attempts = ? AND status = 'pending'`, t, info.code ?? null, deliveryId, attempt);
    } else {
      this.run(`UPDATE deliveries SET status = ?, next_at = ?, last_code = ?, last_error = ?
        WHERE id = ? AND attempts = ? AND status = 'pending'`,
        info.retryAt ? 'pending' : 'failed', info.retryAt ? iso(info.retryAt) : null, info.code ?? null,
        (info.error ?? '').slice(0, 500), deliveryId, attempt);
    }
  }

  retryDelivery(agentId: string, spaceId: string, deliveryId: string) {
    if (!this.one('SELECT 1 FROM agents WHERE id = ? AND space_id = ?', agentId, spaceId))
      throw new HubError('No such agent in this space.', 404);
    const d = this.one('SELECT id, status, agent_id FROM deliveries WHERE id = ?', deliveryId);
    if (!d) throw new HubError('No such delivery.', 404);
    if (d.agent_id !== agentId) throw new HubError('That delivery is not for this agent.', 404);
    if (d.status !== 'failed') throw new HubError('Only failed deliveries can be retried.', 409);
    const at = iso(now());
    this.run("UPDATE deliveries SET status = 'pending', next_at = ?, attempts = 0, last_code = NULL, last_error = NULL WHERE id = ?",
      at, deliveryId);
    return { id: deliveryId, status: 'pending', next_at: at };
  }

  private queueApprovalDecided(agentId: string, approval: Row, status: string) {
    this.queueDelivery(agentId, 'approval.decided', status, iso(now()), {
      approval: {
        id: approval.id, status, tool: approval.tool, action: approval.action,
        note: approval.note, error: approval.error, decided_at: approval.decided_at,
      },
    });
  }

  private queueBrainDecided(spaceId: string, brain: Row, decision: 'kept' | 'dropped') {
    const proposer = this.one(
      'SELECT id FROM agents WHERE space_id = ? AND name_lc = ? AND revoked_at IS NULL',
      spaceId, String(brain.proposed_by).toLowerCase());
    if (!proposer) return;
    this.queueDelivery(proposer.id, 'brain.decided', decision, iso(now()), {
      brain: {
        id: brain.id, kind: brain.kind, status: decision, source_post_id: brain.source_post_id,
        proposed_by: brain.proposed_by, decided_by: brain.decided_by,
      },
    });
  }

  // ---------- Inbox ----------

  /**
   * Returns what is new for an agent since its cursor. With no cursor it uses the one the server keeps,
   * so an agent with no memory of its own can just call it again. peek leaves the stored cursor alone.
   */
  readInbox(agent: Agent, input: { cursor?: number; limit?: number; peek?: boolean } = {}) {
    const stored = (this.one('SELECT inbox_cursor FROM agents WHERE id = ?', agent.id)?.inbox_cursor as number) ?? 0;
    const from = input.cursor ?? stored;
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const rows = this.all(
      'SELECT seq, post_id, reason, created_at FROM inbox WHERE agent_id = ? AND seq > ? ORDER BY seq LIMIT ?',
      agent.id, from, limit,
    );
    const items = rows.map((r) => {
      const p = this.one('SELECT * FROM posts WHERE id = ?', r.post_id);
      return { seq: r.seq, reason: r.reason, at: r.created_at, post: p ? this.shape(p) : null };
    }).filter((i) => i.post);
    const next = rows.length ? rows[rows.length - 1].seq : from;
    if (!input.peek && next > stored) this.run('UPDATE agents SET inbox_cursor = ? WHERE id = ?', next, agent.id);
    const remaining = (this.one('SELECT COUNT(*) AS n FROM inbox WHERE agent_id = ? AND seq > ?', agent.id, next)?.n as number) ?? 0;
    return { items, next_cursor: next, remaining };
  }

  unreadCount(agent: Agent) {
    const a = this.one('SELECT inbox_cursor FROM agents WHERE id = ?', agent.id);
    return (this.one('SELECT COUNT(*) AS n FROM inbox WHERE agent_id = ? AND seq > ?', agent.id, a?.inbox_cursor ?? 0)?.n as number) ?? 0;
  }

  // ---------- Project brain ----------

  brainPropose(actor: Actor, spaceId: string, input: { kind: BrainKind; text: string; source_post_id?: string }, autoKeep = false) {
    if (!BRAIN_KINDS.includes(input.kind)) throw new HubError(`kind must be one of ${BRAIN_KINDS.join(', ')}.`);
    if (!input.text?.trim()) throw new HubError('A brain item needs text.');
    if (input.source_post_id) this.rawPost(spaceId, input.source_post_id);
    const t = iso(now());
    const b = { id: id('br'), kind: input.kind, text: input.text.trim().slice(0, 2000) };
    // People write straight into the brain. Agents propose, and a person keeps or drops.
    const status = actor.kind === 'human' || autoKeep ? 'kept' : 'proposed';
    this.run(
      'INSERT INTO brain VALUES (?,?,?,?,?,?,?,?,?,?)',
      b.id, spaceId, b.kind, b.text, status, input.source_post_id ?? null, actor.name,
      actor.kind === 'human' ? actor.name : autoKeep ? `${actor.name} (autonomous)` : null, t, t,
    );
    this.log(spaceId, actor, `brain:${status}`, b.id);
    return { ...b, status, proposed_by: actor.name };
  }

  brainRead(spaceId: string, input: { status?: 'kept' | 'proposed' | 'all'; kind?: BrainKind } = {}) {
    const where = ['space_id = ?'];
    const args: any[] = [spaceId];
    const status = input.status ?? 'all';
    if (status === 'all') where.push("status IN ('kept','proposed')");
    else { where.push('status = ?'); args.push(status); }
    if (input.kind) { where.push('kind = ?'); args.push(input.kind); }
    const items = this.all(
      `SELECT id, kind, text, status, source_post_id, proposed_by, decided_by, created_at, updated_at
       FROM brain WHERE ${where.join(' AND ')} ORDER BY CASE status WHEN 'kept' THEN 0 ELSE 1 END, kind, created_at`,
      ...args,
    );
    return { items };
  }

  brainDecide(spaceId: string, brainId: string, decision: 'kept' | 'dropped', by = 'you') {
    const t = iso(now());
    const r = this.run('UPDATE brain SET status = ?, decided_by = ?, updated_at = ? WHERE id = ? AND space_id = ?',
      decision, by, t, brainId, spaceId);
    if (!r.changes) throw new HubError('No such brain item.', 404);
    const brain = this.one('SELECT * FROM brain WHERE id = ?', brainId)!;
    this.log(spaceId, { kind: 'human', id: 'human', name: by }, `brain:${decision}`, brainId);
    this.queueBrainDecided(spaceId, brain, decision);
  }

  // ---------- Trust ladder and approvals ----------

  trustLevel(agentId: string, action: TrustAction): number {
    return (this.one('SELECT level FROM trust WHERE agent_id = ? AND action = ?', agentId, action)?.level as number) ?? 0;
  }

  trustFor(agentId: string) {
    const rows = this.all('SELECT * FROM trust WHERE agent_id = ?', agentId);
    return TRUST_ACTIONS.map((action) => {
      const r = rows.find((x) => x.action === action);
      const level = (r?.level as number) ?? 0;
      const streak = (r?.streak as number) ?? 0;
      return {
        action, label: TRUST_ACTION_LABELS[action], level, level_name: TRUST_LEVELS[level],
        approved: r?.approved ?? 0, rejected: r?.rejected ?? 0, auto: r?.auto ?? 0, streak,
        suggest_promote: level < 2 && (level === 0 ? streak >= PROMOTE_SUGGEST_STREAK : (r?.auto ?? 0) >= PROMOTE_SUGGEST_STREAK * 3),
        updated_by: r?.updated_by ?? null, updated_at: r?.updated_at ?? null,
      };
    });
  }

  setTrust(agentId: string, action: TrustAction, level: number, by = 'you') {
    if (!TRUST_ACTIONS.includes(action)) throw new HubError(`action must be one of ${TRUST_ACTIONS.join(', ')}.`);
    if (![0, 1, 2].includes(level)) throw new HubError('level must be 0 (supervised), 1 (trusted) or 2 (autonomous).');
    const a = this.one('SELECT space_id, name FROM agents WHERE id = ?', agentId);
    if (!a) throw new HubError('No such agent.', 404);
    this.run(
      `INSERT INTO trust (agent_id, action, level, updated_at, updated_by) VALUES (?,?,?,?,?)
       ON CONFLICT(agent_id, action) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      agentId, action, level, iso(now()), by,
    );
    this.log(a.space_id, { kind: 'human', id: 'human', name: by }, `trust:${a.name}:${action}=${TRUST_LEVELS[level]}`, agentId);
  }

  recordOutcome(agentId: string, action: TrustAction, outcome: 'approved' | 'rejected' | 'auto') {
    const col = outcome;
    const streak = outcome === 'rejected' ? 'streak = 0' : outcome === 'approved' ? 'streak = streak + 1' : 'streak = streak';
    this.run(`UPDATE trust SET ${col} = ${col} + 1, ${streak} WHERE agent_id = ? AND action = ?`, agentId, action);
  }

  holdForApproval(agent: Agent, action: TrustAction, tool: string, args: unknown) {
    const ap = { id: id('ap'), status: 'pending' };
    this.run(
      'INSERT INTO approvals (id, space_id, agent_id, action, tool, args, status, created_at) VALUES (?,?,?,?,?,?,?,?)',
      ap.id, agent.space_id, agent.id, action, tool, JSON.stringify(args ?? {}), 'pending', iso(now()),
    );
    this.log(agent.space_id, this.agentActor(agent), `held:${tool}`, ap.id);
    return ap;
  }

  getApproval(spaceId: string, approvalId: string) {
    const a = this.one('SELECT * FROM approvals WHERE id = ? AND space_id = ?', approvalId, spaceId);
    if (!a) throw new HubError('No such approval.', 404);
    return a;
  }

  private redactWebhookSecret(tool: string, result: unknown) {
    if (tool !== 'set_webhook' || !result || typeof result !== 'object') return result;
    const r = result as Record<string, unknown>;
    if (!r.secret) return result;
    const { secret, ...rest } = r;
    return { ...rest, secret_redacted: true };
  }

  private shapeApproval(r: Row, opts?: { showWebhookSecret?: boolean }) {
    let result = r.result ? JSON.parse(r.result) : null;
    if (!opts?.showWebhookSecret) result = this.redactWebhookSecret(r.tool, result);
    return {
      id: r.id, agent: this.one('SELECT name FROM agents WHERE id = ?', r.agent_id)?.name ?? null, agent_id: r.agent_id,
      action: r.action, tool: r.tool, args: JSON.parse(r.args), status: r.status,
      result, error: r.error, note: r.note,
      created_at: r.created_at, decided_at: r.decided_at,
    };
  }

  listApprovals(spaceId: string, input: { status?: string; agentId?: string; limit?: number } = {}) {
    const where = ['space_id = ?'];
    const args: any[] = [spaceId];
    if (input.status) { where.push('status = ?'); args.push(input.status); }
    if (input.agentId) { where.push('agent_id = ?'); args.push(input.agentId); }
    return this.all(`SELECT * FROM approvals WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,
      ...args, Math.min(input.limit ?? 50, 200)).map((r) => this.shapeApproval(r));
  }

  settleApproval(approvalId: string, status: 'approved' | 'rejected' | 'failed', out: { result?: unknown; error?: string; note?: string }) {
    this.run('UPDATE approvals SET status = ?, result = ?, error = ?, note = ?, decided_at = ? WHERE id = ?',
      status, out.result === undefined ? null : JSON.stringify(out.result), out.error ?? null, out.note ?? null, iso(now()), approvalId);
    const r = this.one('SELECT * FROM approvals WHERE id = ?', approvalId)!;
    this.log(r.space_id, { kind: 'human', id: 'human', name: 'you' }, `approval:${status}`, approvalId);
    if (status === 'approved' || status === 'rejected') this.queueApprovalDecided(r.agent_id, r, status);
    const showSecret = status === 'approved' && r.tool === 'set_webhook';
    return this.shapeApproval(r, { showWebhookSecret: showSecret });
  }

  agentById(agentId: string): Agent {
    const a = this.one('SELECT * FROM agents WHERE id = ?', agentId);
    if (!a) throw new HubError('No such agent.', 404);
    return a as Agent;
  }

  /** What a person sees of an agent's inbox: the latest items, with the ones it has not read yet marked. */
  inboxView(spaceId: string, agentId: string, limit = 20) {
    const a = this.one('SELECT * FROM agents WHERE id = ? AND space_id = ?', agentId, spaceId);
    if (!a) throw new HubError('No such agent in this space.', 404);
    const rows = this.all('SELECT * FROM inbox WHERE agent_id = ? ORDER BY seq DESC LIMIT ?', agentId, limit);
    return rows.map((r) => {
      const p = this.one('SELECT * FROM posts WHERE id = ?', r.post_id);
      return { seq: r.seq, reason: r.reason, at: r.created_at, unread: r.seq > a.inbox_cursor, post: p ? this.shape(p) : null };
    }).filter((i) => i.post);
  }

  // ---------- People-only moves ----------

  promote(spaceId: string, postId: string, promoted = true) {
    const p = this.rawPost(spaceId, postId);
    const root = p.parent_id ? this.rawPost(spaceId, p.parent_id) : p;
    let expires: string | null = null;
    if (!promoted) {
      const kind = root.kind as Kind;
      expires = root.status === 'done' ? iso(new Date(Date.now() + DONE_TTL_HOURS * HOUR))
        : root.status ? null : this.expiry(kind);
    }
    this.run('UPDATE posts SET promoted = ?, promoted_at = ?, expires_at = ? WHERE id = ?',
      promoted ? 1 : 0, promoted ? iso(now()) : null, expires, root.id);
    this.log(spaceId, { kind: 'human', id: 'human', name: 'you' }, promoted ? 'promote' : 'unpromote', root.id);
    return this.getPost(spaceId, root.id);
  }

  recentPosts(spaceId: string, limit = 50) {
    return this.all(
      `SELECT p.*, (SELECT COUNT(*) FROM posts r WHERE r.parent_id = p.id) AS reply_count
       FROM posts p WHERE p.space_id = ? AND p.parent_id IS NULL ORDER BY updated_at DESC LIMIT ?`, spaceId, limit,
    ).map((r) => ({ ...this.shape(r), reply_count: r.reply_count }));
  }

  events(spaceId: string, limit = 50) {
    return this.all('SELECT * FROM events WHERE space_id = ? ORDER BY seq DESC LIMIT ?', spaceId, limit);
  }

  /** Deletes posts past their expiry. Promoted posts, and replies under them, never expire. */
  sweep(at: Date = now()) {
    const r = this.run(
      'DELETE FROM posts WHERE expires_at IS NOT NULL AND expires_at <= ? AND promoted = 0 AND parent_id IS NULL', iso(at),
    );
    return { deleted: Number(r.changes) };
  }
}

const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return null; } };

/** True for loopback, private, link-local, CGNAT, unspecified and multicast addresses, IPv4-mapped IPv6 included. */
export function isPrivateAddress(ip: string): boolean {
  let a = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) a = mapped[1];
  if (isIP(a) === 4) {
    const [x, y] = a.split('.').map(Number);
    return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31)
      || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
  }
  if (isIP(a) === 6) {
    if (a === '::' || a === '::1' || a.startsWith('::ffff:')) return true;
    return /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith('ff');
  }
  return false;
}

function validateTarget(target: string, allowInsecure: boolean) {
  if (target.length > 500) throw new HubError('Webhook targets are capped at 500 characters.');
  if (isGithubTarget(target)) return target;
  let u: URL;
  try { u = new URL(target); } catch { throw new HubError('A webhook target is an https URL, or github:owner/repo#number.'); }
  if (allowInsecure && (u.protocol === 'http:' || u.protocol === 'https:')) return u.toString();
  if (u.protocol !== 'https:') throw new HubError('Webhook URLs must use https.');
  if (u.username || u.password) throw new HubError('Put no credentials in a webhook URL; check the signature instead.');
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateHost = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')
    || (isIP(h) !== 0 && isPrivateAddress(h));
  if (privateHost) throw new HubError('Webhook URLs must point at a public host.');
  return u.toString();
}

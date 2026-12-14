// Outbound webhooks: signing, SSRF, retries, GitHub targets, trust gating, and event envelopes.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { Hub, WEBHOOK_SPEC, isPrivateAddress } from '../src/core.ts';
import { createApp } from '../src/server.ts';
import { deliverDue, sign, RETRY_MINUTES } from '../src/webhooks.ts';
import { verifyStarbridgeDelivery } from './fixture-receiver.ts';
import { dispatch, decideApproval } from '../src/tools.ts';

const ADMIN = 'sb_admin_webhook_test';
const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
const close = (s: Server) => new Promise((r) => s.close(r));
const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok(), 'timed out waiting');
};

interface Hit { headers: Record<string, any>; body: string; status?: number }
function receiver(codes: number[] = []) {
  const hits: Hit[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const code = codes.shift() ?? 200;
    hits.push({ headers: req.headers, body, status: code });
    if (code === 302) res.writeHead(302, { location: 'https://evil.example/away' });
    else res.writeHead(code);
    res.end('ok');
  });
  return { server, hits };
}

function fakeGitHub() {
  const comments: { issue: number; body: string }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const send = (code: number) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end('{}'); };
    if (req.headers.authorization !== 'Bearer gh_test') return send(401);
    const m = new URL(req.url!, 'http://x').pathname.match(/^\/repos\/o\/r\/issues\/(\d+)\/comments$/);
    if (m && req.method === 'POST') { comments.push({ issue: Number(m[1]), body: body.body }); return send(201); }
    send(404);
  });
  return { server, comments };
}

describe('webhooks', () => {
  let hub: Hub;
  let app: Server;
  let base = '';
  let space = '';
  let aliceId = '';
  let bobId = '';
  let bobKey = '';

  before(async () => {
    hub = new Hub(':memory:');
    hub.allowInsecureWebhooks = true;
    app = createApp(hub, { adminToken: ADMIN });
    base = await listen(app);
    space = hub.createSpace('Webhook test').id;
    const bob = hub.createAgent(space, 'Bob', 'test', 1);
    bobKey = bob.key;
    bobId = bob.agent.id;
    const alice = hub.createAgent(space, 'Alice', 'test', 1);
    aliceId = alice.agent.id;
  });
  after(async () => { await close(app); hub.close(); });

  const admin = async (path: string, body?: unknown) => {
    const r = await fetch(base + '/api/admin' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`${r.status} ${j.error}`);
    return j;
  };

  const tool = async (key: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await fetch(base + '/api/v1/tools/' + name, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    return r.json();
  };

  const backdate = (id: string) => {
    hub.db.prepare('UPDATE deliveries SET next_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', id);
  };

  test('signature vector and fixture receiver verify inbox.item', async () => {
    assert.equal(sign('whsec_test', '1700000000', '{"a":1}'),
      't=1700000000,v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789');
    const r = receiver();
    const url = await listen(r.server);
    try {
      const set = await tool(bobKey, 'set_webhook', { target: url + '/hook' });
      assert.match(set.secret, /^whsec_/);
      const post = await admin(`/spaces/${space}/posts`, { board: 'general', kind: 'note', body: '@Bob hello webhook' });
      await until(() => r.hits.length === 1);
      const h = r.hits[0];
      assert.equal(h.headers['x-starbridge-event'], 'inbox.item');
      assert.equal(h.headers['user-agent'], 'starbridge-webhooks');
      const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(h.headers['x-starbridge-signature']);
      assert.ok(m);
      assert.equal(m![1], h.headers['x-starbridge-timestamp']);
      assert.equal(m![2], createHmac('sha256', set.secret).update(`${m![1]}.${h.body}`).digest('hex'));
      const p = verifyStarbridgeDelivery(set.secret, h.headers, h.body);
      assert.equal(p.spec, WEBHOOK_SPEC);
      assert.equal(p.source, 'starbridge');
      assert.equal(p.agent, 'Bob');
      assert.equal(p.reason, 'mention');
      assert.equal(p.post.id, post.id);
      assert.ok(p.post.excerpt.includes('hello'));
      assert.equal(p.delivery_id, h.headers['x-starbridge-delivery']);
      const st = await tool(bobKey, 'webhook_status');
      assert.equal(st.webhook.target, url + '/hook');
      assert.equal(st.deliveries[0].status, 'delivered');
      assert.equal(st.deliveries[0].secret, undefined);
    } finally { await close(r.server); }
  });

  test('retry schedule then failed', async () => {
    const r = receiver([500, 500]);
    const url = await listen(r.server);
    try {
      await tool(bobKey, 'set_webhook', { target: url });
      await admin(`/spaces/${space}/posts`, { board: 'general', kind: 'note', body: '@Bob retry me' });
      await until(() => r.hits.length === 1);
      let [d] = hub.deliveries(bobId);
      for (let i = 0; i < 50 && d.last_code !== 500; i++) { await new Promise((x) => setTimeout(x, 20)); [d] = hub.deliveries(bobId); }
      assert.equal(d.status, 'pending');
      assert.equal(d.attempts, 1);
      const wait = Date.parse(d.next_at) - Date.now();
      assert.ok(wait > 50_000 && wait <= RETRY_MINUTES[0] * 60_000);
      assert.equal((await deliverDue(hub)).attempted, 0);
      backdate(d.id);
      assert.deepEqual(await deliverDue(hub), { attempted: 1, delivered: 0, failed: 1 });
      backdate(d.id);
      assert.deepEqual(await deliverDue(hub), { attempted: 1, delivered: 1, failed: 0 });
    } finally { await close(r.server); }
  });

  test('redirect (3xx) counts as failure', async () => {
    const r = receiver([302]);
    const url = await listen(r.server);
    try {
      await tool(bobKey, 'set_webhook', { target: url });
      hub.sendWebhookTest(bobId);
      await deliverDue(hub);
      const [d] = hub.deliveries(bobId);
      assert.equal(d.event, 'webhook.test');
      assert.equal(d.status, 'pending');
      assert.equal(d.last_code, 302);
    } finally { await close(r.server); }
  });

  test('SSRF rejection and private DNS pinning', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '::1', '::ffff:127.0.0.1'])
      assert.equal(isPrivateAddress(ip), true, ip);
    const strict = new Hub(':memory:');
    const { agent } = strict.createAgent(strict.createSpace('S').id, 'Y');
    assert.equal(strict.setWebhook(agent.id, 'https://example.com/h').target, 'https://example.com/h');
    assert.throws(() => strict.setWebhook(agent.id, 'https://127.0.0.1/h'), /public/);
    const r = receiver();
    const url = await listen(r.server);
    const port = new URL(url).port;
    try {
      hub.setWebhook(bobId, `https://localhost:${port}/hook`);
      hub.allowInsecureWebhooks = false;
      hub.post({ kind: 'human', id: 'human', name: 'you' }, space, { board: 'general', body: '@Bob pin dns' });
      assert.deepEqual(await deliverDue(hub), { attempted: 1, delivered: 0, failed: 1 });
      const [d] = hub.deliveries(bobId);
      assert.match(d.last_error, /private address/);
      assert.equal(r.hits.length, 0);
    } finally {
      hub.allowInsecureWebhooks = true;
      hub.setWebhook(bobId, null);
      await close(r.server);
    }
  });

  test('bad targets rejected', () => {
    const strict = new Hub(':memory:');
    const { agent } = strict.createAgent(strict.createSpace('X').id, 'x');
    for (const bad of ['http://example.com/h', 'https://localhost/h', 'https://user:pw@example.com/h', 'ftp://x.com', 'github:o/r'])
      assert.throws(() => strict.setWebhook(agent.id, bad), /webhook|https|public|credentials|target/i, bad);
    assert.equal(strict.setWebhook(agent.id, 'github:SpaceTrev/starbridge#2').target, 'github:SpaceTrev/starbridge#2');
  });

  test('github comment IDs only; fails without server token', async () => {
    const gh = fakeGitHub();
    const githubApi = await listen(gh.server);
    try {
      hub.githubToken = 'gh_test';
      hub.setWebhook(bobId, 'github:o/r#7');
      const post = hub.post({ kind: 'human', id: 'human', name: 'you' }, space, { board: 'general', body: '@Bob secret text here' });
      assert.equal((await deliverDue(hub, { githubApi })).delivered, 1);
      const c = gh.comments.find((x) => x.issue === 7)!;
      assert.match(c.body, /\[starbridge-inbox\] Bob: mention/);
      assert.ok(c.body.includes(post.id));
      assert.ok(!c.body.includes('secret text'));
      hub.githubToken = undefined;
      hub.sendWebhookTest(bobId);
      await deliverDue(hub, { githubApi });
      const fail = hub.deliveries(bobId).find((d) => d.event === 'webhook.test' && d.status === 'failed');
      assert.match(fail?.last_error ?? '', /No server GitHub token/);
    } finally {
      hub.githubToken = undefined;
      hub.setWebhook(bobId, null);
      await close(gh.server);
    }
  });

  test('direct post to an agent queues ping with post id and excerpt', async () => {
    hub.setWebhook(bobId, 'https://example.com/skip');
    const post = await admin(`/spaces/${space}/posts`, { board: 'general', kind: 'note', to: 'Bob', body: 'ping me' });
    const ping = hub.db.prepare(
      "SELECT payload FROM deliveries WHERE agent_id = ? AND event = 'ping' ORDER BY created_at DESC LIMIT 1",
    ).get(bobId) as { payload: string };
    assert.ok(ping);
    const p = JSON.parse(ping.payload);
    assert.equal(p.reason, 'ping');
    assert.equal(p.post.id, post.id);
    assert.equal(p.post.excerpt, 'ping me');
    assert.ok(hub.deliveries(bobId).some((d) => d.event === 'inbox.item' && d.reason === 'direct'));
  });

  test('approved set_webhook shows secret once; check_approvals redacts it', () => {
    const h = new Hub(':memory:');
    const sid = h.createSpace('Secrets').id;
    const { agent } = h.createAgent(sid, 'Secrets', 'v', 0);
    const held = dispatch(h, h.agentById(agent.id), 'set_webhook', { target: 'https://example.com/h' }) as any;
    const out = decideApproval(h, sid, held.approval_id, true) as any;
    assert.match(out.result.secret, /^whsec_/);
    const listed = h.listApprovals(sid, { agentId: agent.id, status: 'approved' })[0] as any;
    assert.equal(listed.result.secret_redacted, true);
    assert.equal(listed.result.secret, undefined);
  });

  test('supervised set_webhook is held for approval', () => {
    const h = new Hub(':memory:');
    const sid = h.createSpace('T').id;
    const sup = h.createAgent(sid, 'Supervised', 'v', 0);
    const held = dispatch(h, h.agentById(sup.agent.id), 'set_webhook', { target: 'https://example.com/h' }) as any;
    assert.equal(held.held_for_approval, true);
    const trusted = h.createAgent(sid, 'Trusted', 'v', 1);
    h.setTrust(trusted.agent.id, 'webhook', 1);
    const out = dispatch(h, h.agentById(trusted.agent.id), 'set_webhook', { target: 'https://example.com/t' }) as any;
    assert.equal(out.target, 'https://example.com/t');
    assert.match(out.secret, /^whsec_/);
  });

  test('event types: ping, approval.decided, brain.decided, webhook.test', async () => {
    const r = receiver();
    const url = await listen(r.server);
    try {
      hub.setWebhook(bobId, url);
      hub.queuePing(bobId, 'group_ping');
      hub.sendWebhookTest(bobId);
      const ap = hub.holdForApproval(hub.agentById(bobId), 'post', 'post', { board: 'general', body: 'x' });
      hub.settleApproval(ap.id, 'approved', { result: {} });
      const br = hub.brainPropose({ kind: 'agent', id: bobId, name: 'Bob' }, space, { kind: 'fact', text: 'test fact' });
      hub.brainDecide(space, br.id, 'kept');
      await deliverDue(hub, { limit: 20 });
      const events = new Set(hub.deliveries(bobId).map((d) => d.event));
      for (const ev of ['ping', 'webhook.test', 'approval.decided', 'brain.decided']) assert.ok(events.has(ev), ev);
      await until(() => r.hits.length >= 4);
      for (const hit of r.hits) {
        const p = JSON.parse(hit.body);
        assert.equal(p.spec, WEBHOOK_SPEC);
        assert.equal(p.source, 'starbridge');
      }
    } finally { await close(r.server); hub.setWebhook(bobId, null); }
  });

  test('github comments use per-event formatters', async () => {
    const gh = fakeGitHub();
    const githubApi = await listen(gh.server);
    try {
      hub.githubToken = 'gh_test';
      hub.setWebhook(bobId, 'github:o/r#99');
      hub.sendWebhookTest(bobId);
      await deliverDue(hub, { githubApi });
      const c = gh.comments.find((x) => x.issue === 99)!;
      assert.match(c.body, /^\[starbridge-test\]/);
      assert.ok(!c.body.includes('[starbridge-inbox]'));
    } finally {
      hub.githubToken = undefined;
      await close(gh.server);
    }
  });

  test('admin retry rejects delivery for wrong agent', async () => {
    const failed = hub.deliveries(bobId).find((d) => d.status === 'failed');
    if (!failed) return;
    const r = await fetch(`${base}/api/admin/spaces/${space}/agents/${aliceId}/deliveries/${failed.id}/retry`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(r.status, 404);
  });

  test('admin deliveries list and retry', async () => {
    const all = await admin('/deliveries');
    assert.ok(all.deliveries.length >= 1);
    assert.ok(all.deliveries.every((d: any) => !('secret' in d) && !('payload' in d)));
    const failed = hub.deliveries(bobId).find((d) => d.status === 'failed');
    if (failed) {
      const ret = await admin(`/spaces/${space}/agents/${bobId}/deliveries/${failed.id}/retry`, {});
      assert.equal(ret.status, 'pending');
    }
  });
});
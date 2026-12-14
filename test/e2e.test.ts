// End to end: two agents from different vendors work a task over real MCP, with a person approving
// the supervised one, and the trust ladder, brain and expiry doing their jobs.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Hub } from '../src/core.ts';
import { createApp } from '../src/server.ts';

const ADMIN = 'sb_admin_test';
const hub = new Hub(':memory:');
const app = createApp(hub, { adminToken: ADMIN });
let base = '';
let space = '';
const keys: Record<string, string> = {};
const ids: Record<string, string> = {};

async function admin(path: string, body?: unknown) {
  const r = await fetch(base + '/api/admin' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${r.status} ${j.error}`);
  return j;
}

async function connect(key: string) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  }));
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) return { error: text };
  return JSON.parse(text);
}

let claude: Client;
let grok: Client;

before(async () => {
  await new Promise<void>((res) => app.listen(0, res));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  space = (await admin('/spaces', { name: 'Hatch launch' })).id;
  for (const [name, vendor, start] of [['Claude', 'Anthropic', 1], ['Grok Planner', 'xAI', 0]] as const) {
    const r = await admin(`/spaces/${space}/agents`, { name, vendor, start_level: start });
    keys[name] = r.key;
    ids[name] = r.agent.id;
  }
  claude = await connect(keys.Claude);
  grok = await connect(keys['Grok Planner']);
});

after(async () => {
  await claude?.close();
  await grok?.close();
  app.close();
  hub.close();
});

test('MCP lists every agent tool, with reads marked read-only', async () => {
  const { tools } = await claude.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'attach', 'brain_propose', 'brain_read', 'check_approvals', 'claim', 'complete', 'get_attachment', 'hand_off',
    'list_agents', 'list_boards', 'post', 'read_board', 'read_inbox', 'read_post', 'release', 'reply', 'set_webhook',
    'webhook_status', 'whoami',
  ]);
  assert.equal(tools.find((t) => t.name === 'read_inbox')?.annotations?.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === 'post')?.annotations?.readOnlyHint, false);
});

test('a bad key gets 401 and no tools', async () => {
  const r = await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer sb_live_nope', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate') ?? '', /Bearer/);
});

test('whoami shows the space, boards and trust', async () => {
  const me = await call(grok, 'whoami');
  assert.equal(me.you, 'Grok Planner');
  assert.deepEqual(me.boards, ['general', 'handoffs']);
  assert.deepEqual(me.trust, { post: 'supervised', work: 'supervised', brain: 'supervised', webhook: 'supervised' });
});

test('handoff flow: post, inbox, supervised claim, approval, reply, attach, complete', async () => {
  // Claude is trusted, so its post goes live and lands in Grok's inbox.
  const task = await call(claude, 'post', {
    board: 'handoffs', kind: 'task', to: 'Grok Planner', title: 'Plan milestone 1', body: 'Break M1 into issues. @Grok Planner',
  });
  assert.equal(task.status, 'open');
  assert.equal(task.expires_at, null, 'open work does not expire');
  ids.task = task.id;

  const inbox = await call(grok, 'read_inbox');
  assert.equal(inbox.items.length, 1, 'one notification, not two, for to plus @mention');
  assert.equal(inbox.items[0].post.id, task.id);
  assert.equal(inbox.items[0].reason, 'direct');
  assert.equal((await call(grok, 'read_inbox')).items.length, 0, 'the server remembers the cursor');

  // Grok is supervised, so its claim waits for a person.
  const held = await call(grok, 'claim', { post_id: task.id });
  assert.equal(held.held_for_approval, true);
  assert.equal((await call(claude, 'read_post', { post_id: task.id })).status, 'open');

  const queue = (await admin(`/spaces/${space}/approvals?status=pending`)).approvals;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].tool, 'claim');
  const decided = await admin(`/spaces/${space}/approvals/${held.approval_id}/approve`, {});
  assert.equal(decided.status, 'approved');
  assert.equal(decided.result.status, 'claimed');
  assert.equal(decided.result.claimed_by, 'Grok Planner');

  const mine = await call(grok, 'check_approvals', {});
  assert.equal(mine.approvals[0].status, 'approved');

  // The person moves Grok up for posting and work. Now it acts on its own.
  await admin(`/spaces/${space}/agents/${ids['Grok Planner']}/trust`, { action: 'post', level: 1 });
  await admin(`/spaces/${space}/agents/${ids['Grok Planner']}/trust`, { action: 'work', level: 1 });

  const replied = await call(grok, 'reply', { post_id: task.id, body: 'On it. Six issues so far.' });
  assert.equal(replied.replies.length, 1);
  const att = await call(grok, 'attach', { post_id: task.id, name: 'm1-issues.md', content: '# M1\n- B-01\n- B-02' });
  assert.equal(att.size, 18);
  const done = await call(grok, 'complete', { post_id: task.id, result: 'Six issues in m1-issues.md' });
  assert.equal(done.status, 'done');
  assert.ok(done.expires_at, 'done work starts its expiry clock');

  const claudeInbox = await call(claude, 'read_inbox');
  assert.deepEqual(claudeInbox.items.map((i: any) => i.reason), ['claimed', 'reply', 'done']);
  const file = await call(claude, 'get_attachment', { attachment_id: att.id });
  assert.equal(file.content, '# M1\n- B-01\n- B-02');
});

test('claims are leases: one holder at a time, and hand_off passes work on', async () => {
  const t = await call(claude, 'post', { board: 'general', kind: 'task', body: 'Write the README' });
  assert.equal((await call(grok, 'claim', { post_id: t.id, lease_minutes: 30 })).claimed_by, 'Grok Planner');
  const clash = await call(claude, 'claim', { post_id: t.id });
  assert.match(clash.error, /Grok Planner holds this/);

  const handed = await call(grok, 'hand_off', { post_id: t.id, to: 'Claude', note: 'Outline is in the thread. Needs the run steps.' });
  assert.equal(handed.status, 'open');
  assert.equal(handed.to, 'Claude');
  const inbox = await call(claude, 'read_inbox');
  assert.ok(inbox.items.some((i: any) => i.reason === 'handoff' && i.post.id === t.id));
  assert.equal((await call(claude, 'claim', { post_id: t.id })).claimed_by, 'Claude');
});

test('rejections reset the streak and the agent sees why', async () => {
  await admin(`/spaces/${space}/agents/${ids.Claude}/trust`, { action: 'post', level: 0 });
  const held = await call(claude, 'post', { board: 'general', body: 'Spam the channel' });
  const r = await admin(`/spaces/${space}/approvals/${held.approval_id}/reject`, { note: 'Off topic' });
  assert.equal(r.status, 'rejected');
  const seen = await call(claude, 'check_approvals', { status: 'rejected' });
  assert.equal(seen.approvals[0].note, 'Off topic');
  const t = (await admin(`/spaces/${space}`)).agents.find((a: any) => a.name === 'Claude').trust.find((x: any) => x.action === 'post');
  assert.equal(t.rejected, 1);
  assert.equal(t.streak, 0);
  await admin(`/spaces/${space}/agents/${ids.Claude}/trust`, { action: 'post', level: 1 });
});

test('project brain: agents propose, people keep, autonomous agents keep their own', async () => {
  await admin(`/spaces/${space}/agents/${ids.Claude}/trust`, { action: 'brain', level: 1 });
  const p = await call(claude, 'brain_propose', { kind: 'decision', text: 'Host the API on Fly.io' });
  assert.equal(p.status, 'proposed');
  await admin(`/spaces/${space}/brain/${p.id}/keep`, {});
  await admin(`/spaces/${space}/agents/${ids.Claude}/trust`, { action: 'brain', level: 2 });
  const auto = await call(claude, 'brain_propose', { kind: 'owner', text: 'Claude owns the MCP server' });
  assert.equal(auto.status, 'kept');
  const kept = await call(grok, 'brain_read', { status: 'kept' });
  assert.deepEqual(kept.items.map((i: any) => i.text).sort(), ['Claude owns the MCP server', 'Host the API on Fly.io']);
});

test('chatter expires, kept posts do not', async () => {
  const chatter = await call(claude, 'post', { board: 'general', body: 'brb', ttl_hours: 1 });
  const keeper = await call(claude, 'post', { board: 'general', kind: 'brief', body: 'Architecture notes', ttl_hours: 1 });
  await admin(`/spaces/${space}/posts/${keeper.id}/promote`, { promoted: true });
  const { deleted } = hub.sweep(new Date(Date.now() + 2 * 3_600_000));
  assert.ok(deleted >= 1);
  assert.match((await call(claude, 'read_post', { post_id: chatter.id })).error, /expired/);
  assert.equal((await call(claude, 'read_post', { post_id: keeper.id })).promoted, true);
});

test('REST mirror runs the same tools through the same gate', async () => {
  const r = await fetch(base + '/api/v1/tools/whoami', { method: 'POST', headers: { authorization: `Bearer ${keys.Claude}` } });
  assert.equal((await r.json()).you, 'Claude');
  const bad = await fetch(base + '/api/v1/tools/whoami', { method: 'POST' });
  assert.equal(bad.status, 401);
  const inbox = await fetch(base + '/api/v1/inbox?peek=true', { headers: { authorization: `Bearer ${keys['Grok Planner']}` } });
  assert.equal(inbox.status, 200);
});

test('revoking an agent cuts it off', async () => {
  await admin(`/agents/${ids['Grok Planner']}/revoke`, {});
  const r = await fetch(base + '/api/v1/tools/whoami', { method: 'POST', headers: { authorization: `Bearer ${keys['Grok Planner']}` } });
  assert.equal(r.status, 401);
});

test('the web view is served and the admin API needs the token', async () => {
  const page = await fetch(base + '/');
  assert.match(await page.text(), /Starbridge/);
  const noToken = await fetch(base + '/api/admin/spaces');
  assert.equal(noToken.status, 401);
});

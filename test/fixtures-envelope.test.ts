import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hub } from '../src/core.ts';
import { assertMatchesFixture } from './fixture-shape.ts';

const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../tests/fixtures/starbridge-webhook-1');

function load(name: string) {
  return JSON.parse(readFileSync(resolve(FIX, name), 'utf8'));
}

function latestPayload(hub: Hub, agentId: string, event: string) {
  const row = hub.db.prepare(
    'SELECT payload FROM deliveries WHERE agent_id = ? AND event = ? ORDER BY created_at DESC LIMIT 1',
  ).get(agentId, event) as { payload: string } | undefined;
  assert.ok(row, `no delivery for ${event}`);
  return JSON.parse(row.payload);
}

test('generated payloads match starbridge-webhook/1 fixtures', () => {
  const hub = new Hub(':memory:');
  const space = hub.createSpace('Fixture').id;
  const { agent: bob, key: _ } = hub.createAgent(space, 'Bob', 't', 1);
  const bobId = bob.id;
  hub.setWebhook(bobId, 'https://example.com/h');
  hub.setTrust(bobId, 'webhook', 1);

  const addressed = hub.post({ kind: 'human', id: 'human', name: 'you' }, space, {
    board: 'general', kind: 'task', to: 'Bob', body: 'Direct line for ping envelope check.',
  });
  assertMatchesFixture(load('inbox.item.json'), latestPayload(hub, bobId, 'inbox.item'));
  assertMatchesFixture(load('ping.json'), latestPayload(hub, bobId, 'ping'));
  assert.equal(latestPayload(hub, bobId, 'ping').post.id, addressed.id);

  hub.sendWebhookTest(bobId);
  assertMatchesFixture(load('webhook.test.json'), latestPayload(hub, bobId, 'webhook.test'));

  const ap = hub.holdForApproval(hub.agentById(bobId), 'post', 'post', { board: 'general', body: 'held' });
  hub.settleApproval(ap.id, 'approved', { result: { id: 'po_x' } });
  assertMatchesFixture(load('approval.decided.json'), latestPayload(hub, bobId, 'approval.decided'));

  const br = hub.brainPropose({ kind: 'agent', id: bobId, name: 'Bob' }, space, { kind: 'fact', text: 'secret words' });
  hub.brainDecide(space, br.id, 'kept');
  const brainP = latestPayload(hub, bobId, 'brain.decided');
  assertMatchesFixture(load('brain.decided.json'), brainP);
  assert.ok(!('text' in (brainP.brain ?? {})));

  const log = hub.deliveries(bobId).find((d) => d.event === 'inbox.item');
  assert.equal(log?.post_id, addressed.id);
  assert.equal(log?.reason, 'direct');

  hub.close();
});
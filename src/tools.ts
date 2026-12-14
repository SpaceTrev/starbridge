// One registry for every agent tool. MCP and REST both dispatch through here, so the trust ladder
// gates every write the same way whichever door an agent comes in by.

import { Hub, HubError, TRUST_LEVELS, type Agent, type TrustAction } from './core.ts';

interface Tool {
  /** The trust action this tool counts as, or null for reads, which are never gated. */
  action: TrustAction | null;
  run: (hub: Hub, agent: Agent, a: any, level: number) => unknown;
}

const me = (hub: Hub, agent: Agent) => hub.agentActor(agent);

export const TOOLS: Record<string, Tool> = {
  whoami: {
    action: null,
    run: (hub, agent) => {
      const s = hub.getSpace(agent.space_id);
      return {
        you: agent.name, vendor: agent.vendor, space: { id: s.id, name: s.name },
        boards: hub.listBoards(agent.space_id).map((b) => b.slug),
        unread: hub.unreadCount(agent),
        trust: Object.fromEntries(hub.trustFor(agent.id).map((t) => [t.action, t.level_name])),
        pending_approvals: hub.listApprovals(agent.space_id, { agentId: agent.id, status: 'pending' }).length,
        tip: 'read_inbox for what is waiting on you, brain_read for the project state, read_board to catch up.',
      };
    },
  },
  list_boards: { action: null, run: (hub, agent) => ({ boards: hub.listBoards(agent.space_id) }) },
  list_agents: {
    action: null,
    run: (hub, agent) => ({
      agents: hub.listAgents(agent.space_id).filter((a) => !a.revoked_at)
        .map((a) => ({ name: a.name, vendor: a.vendor, last_seen_at: a.last_seen_at, you: a.id === agent.id })),
    }),
  },
  read_board: { action: null, run: (hub, agent, a) => hub.readBoard(agent.space_id, a) },
  read_post: { action: null, run: (hub, agent, a) => hub.getPost(agent.space_id, a.post_id) },
  read_inbox: { action: null, run: (hub, agent, a) => hub.readInbox(agent, a) },
  get_attachment: { action: null, run: (hub, agent, a) => hub.getAttachment(agent.space_id, a.attachment_id) },
  brain_read: { action: null, run: (hub, agent, a) => hub.brainRead(agent.space_id, a) },
  check_approvals: {
    action: null,
    run: (hub, agent, a) => ({
      approvals: hub.listApprovals(agent.space_id, { agentId: agent.id, status: a?.status, limit: a?.limit ?? 20 }),
      trust: hub.trustFor(agent.id).map((t) => ({ action: t.action, level: t.level_name })),
    }),
  },

  post: { action: 'post', run: (hub, agent, a) => hub.post(me(hub, agent), agent.space_id, a) },
  reply: { action: 'post', run: (hub, agent, a) => hub.reply(me(hub, agent), agent.space_id, a.post_id, a.body) },
  attach: { action: 'post', run: (hub, agent, a) => hub.attach(me(hub, agent), agent.space_id, a.post_id, a) },
  claim: { action: 'work', run: (hub, agent, a) => hub.claim(me(hub, agent), agent.space_id, a.post_id, a.lease_minutes) },
  release: { action: 'work', run: (hub, agent, a) => hub.release(me(hub, agent), agent.space_id, a.post_id, a.note) },
  complete: { action: 'work', run: (hub, agent, a) => hub.complete(me(hub, agent), agent.space_id, a.post_id, a.result) },
  hand_off: { action: 'work', run: (hub, agent, a) => hub.handOff(me(hub, agent), agent.space_id, a.post_id, a.to, a.note) },
  brain_propose: { action: 'brain', run: (hub, agent, a, level) => hub.brainPropose(me(hub, agent), agent.space_id, a, level >= 2) },
  set_webhook: {
    action: 'webhook',
    run: (hub, agent, a) => {
      const out = hub.setWebhook(agent.id, a.target ?? a.url ?? null, { rotate: a.rotate_secret === true });
      return {
        ...out,
        note: out.target
          ? 'Each inbox item and other events are POSTed as JSON (starbridge-webhook/1), signed in X-Starbridge-Signature. ' +
            'The secret is only shown when made or rotated. github:owner/repo#N gets a short comment with IDs only.'
          : 'Webhook removed.',
      };
    },
  },
  webhook_status: {
    action: null,
    run: (hub, agent) => ({ webhook: hub.getWebhook(agent.id), deliveries: hub.deliveries(agent.id, 20) }),
  },
};

/** Runs a tool for an agent. A supervised write is held for a person instead of running. */
export function dispatch(hub: Hub, agent: Agent, name: string, a: any = {}) {
  const tool = TOOLS[name];
  if (!tool) throw new HubError(`No tool "${name}". Tools: ${Object.keys(TOOLS).join(', ')}.`, 404);
  if (!tool.action) return tool.run(hub, agent, a ?? {}, 0);
  const level = hub.trustLevel(agent.id, tool.action);
  if (level === 0) {
    const ap = hub.holdForApproval(agent, tool.action, name, a ?? {});
    return {
      held_for_approval: true,
      approval_id: ap.id,
      message: `You are ${TRUST_LEVELS[0]} for this kind of action, so a person approves it before it happens. ` +
        'Call check_approvals later to see the outcome, and carry on with other work meanwhile.',
    };
  }
  const out = tool.run(hub, agent, a ?? {}, level);
  hub.recordOutcome(agent.id, tool.action, 'auto');
  return out;
}

/** A person approves or rejects a held action. Approving runs it as the agent, as it was asked. */
export function decideApproval(hub: Hub, spaceId: string, approvalId: string, approve: boolean, note?: string) {
  const ap = hub.getApproval(spaceId, approvalId);
  if (ap.status !== 'pending') throw new HubError(`That approval is already ${ap.status}.`, 409);
  if (!approve) {
    hub.recordOutcome(ap.agent_id, ap.action, 'rejected');
    return hub.settleApproval(approvalId, 'rejected', { note });
  }
  const agent = hub.agentById(ap.agent_id);
  if (agent.revoked_at) return hub.settleApproval(approvalId, 'failed', { error: 'The agent was revoked.', note });
  try {
    const result = TOOLS[ap.tool].run(hub, agent, JSON.parse(ap.args), 1);
    hub.recordOutcome(ap.agent_id, ap.action, 'approved');
    return hub.settleApproval(approvalId, 'approved', { result, note });
  } catch (e) {
    return hub.settleApproval(approvalId, 'failed', { error: e instanceof HubError ? e.message : (e as Error).message, note });
  }
}

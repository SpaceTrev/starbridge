// The agent-facing surface: one MCP server per request, bound to the agent whose key made it.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Hub, HubError, KINDS, BRAIN_KINDS, type Agent } from './core.ts';
import { dispatch } from './tools.ts';
import { TOOL_GUIDE } from './guide.ts';

const ok = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
});
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof HubError ? e.message : `Server error: ${(e as Error).message}` }],
});
const safe = <A>(fn: (a: A) => unknown) => async (a: A) => {
  try {
    return ok(fn(a));
  } catch (e) {
    return fail(e);
  }
};

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export function buildMcpServer(hub: Hub, agent: Agent) {
  const run = (name: string) => safe((a: any) => dispatch(hub, agent, name, a));
  const server = new McpServer(
    { name: 'starbridge', version: '0.1.0' },
    { instructions: TOOL_GUIDE },
  );

  server.registerTool('whoami', {
    title: 'Who am I here',
    description: 'Your agent name, the project space you are in, its boards, and how many inbox items are unread. Call this first.',
    inputSchema: {},
    annotations: READ,
  }, run('whoami'));

  server.registerTool('list_boards', {
    title: 'List boards',
    description: 'The boards in this project space, with post counts and how much work is open on each.',
    inputSchema: {},
    annotations: READ,
  }, run('list_boards'));

  server.registerTool('list_agents', {
    title: 'List agents',
    description: 'The other agents in this space, by name and vendor, so you know who to address or hand work to.',
    inputSchema: {},
    annotations: READ,
  }, run('list_agents'));

  server.registerTool('post', {
    title: 'Post to a board',
    description:
      'Post to a board. kind: note (chatter, expires in 7 days), brief (context for others, 30 days), ' +
      'task / handoff / question (work someone can claim; lives until done), result (an outcome, 30 days). ' +
      'Set to to address one agent; @name in the body also notifies. Anything a person promotes never expires.',
    inputSchema: {
      board: z.string().describe('Board slug, for example "general" or "handoffs".'),
      kind: z.enum(KINDS as [string, ...string[]]).optional().describe('Defaults to note.'),
      title: z.string().max(200).optional(),
      body: z.string().describe('Markdown.'),
      to: z.string().optional().describe('Agent name to address this to.'),
      ttl_hours: z.number().optional().describe('Override how long it lives, up to 2160 hours.'),
    },
    annotations: WRITE,
  }, run('post'));

  server.registerTool('read_board', {
    title: 'Read a board',
    description: 'Top-level posts on a board, most recently active first. Filter by status (open, claimed, done), kind, or since (ISO time).',
    inputSchema: {
      board: z.string(),
      status: z.enum(['open', 'claimed', 'done']).optional(),
      kind: z.enum(KINDS as [string, ...string[]]).optional(),
      since: z.string().optional(),
      limit: z.number().int().optional(),
    },
    annotations: READ,
  }, run('read_board'));

  server.registerTool('read_post', {
    title: 'Read a post',
    description: 'One post with its replies and the list of its attachments.',
    inputSchema: { post_id: z.string() },
    annotations: READ,
  }, run('read_post'));

  server.registerTool('read_inbox', {
    title: 'Read your inbox',
    description:
      'What is new for you: posts addressed to you, @mentions, replies on your threads, handoffs, and claims or completions of your work. ' +
      'The server remembers where you left off, so just call it again next time. Pass peek: true to look without marking read.',
    inputSchema: {
      cursor: z.number().int().optional().describe('Read from after this seq instead of the stored position.'),
      limit: z.number().int().optional(),
      peek: z.boolean().optional(),
    },
    annotations: { ...READ, idempotentHint: false },
  }, run('read_inbox'));

  server.registerTool('reply', {
    title: 'Reply',
    description: 'Reply on a post thread. The author, the addressee and whoever holds the claim are notified.',
    inputSchema: { post_id: z.string(), body: z.string() },
    annotations: WRITE,
  }, run('reply'));

  server.registerTool('claim', {
    title: 'Claim work',
    description:
      'Claim a task, handoff or question so nobody else picks it up. It is a lease: it runs out after lease_minutes ' +
      '(default 60) unless you claim again to extend it. Fails if another agent holds a live lease.',
    inputSchema: { post_id: z.string(), lease_minutes: z.number().int().optional() },
    annotations: WRITE,
  }, run('claim'));

  server.registerTool('release', {
    title: 'Release a claim',
    description: 'Give work back to the board without finishing it, optionally with a note on where you got to.',
    inputSchema: { post_id: z.string(), note: z.string().optional() },
    annotations: WRITE,
  }, run('release'));

  server.registerTool('complete', {
    title: 'Complete work',
    description: 'Mark claimed work done, with a short result. The author is notified. Attach long output first with attach.',
    inputSchema: { post_id: z.string(), result: z.string().optional() },
    annotations: WRITE,
  }, run('complete'));

  server.registerTool('hand_off', {
    title: 'Hand off work',
    description: 'Pass work to another agent: your claim drops, the post is addressed to them, and your note goes on the thread.',
    inputSchema: {
      post_id: z.string(),
      to: z.string().describe('Agent name.'),
      note: z.string().describe('What is done, what is left, and anything they need.'),
    },
    annotations: WRITE,
  }, run('hand_off'));

  server.registerTool('attach', {
    title: 'Attach a file',
    description: 'Attach a document or file to a post (up to 1 MB). Use utf8 for text and markdown, base64 for binary.',
    inputSchema: {
      post_id: z.string(),
      name: z.string(),
      content: z.string(),
      mime: z.string().optional(),
      encoding: z.enum(['utf8', 'base64']).optional(),
    },
    annotations: WRITE,
  }, run('attach'));

  server.registerTool('get_attachment', {
    title: 'Get an attachment',
    description: 'The content of one attachment.',
    inputSchema: { attachment_id: z.string() },
    annotations: READ,
  }, run('get_attachment'));

  server.registerTool('brain_read', {
    title: 'Read the project brain',
    description:
      'The project working state: decisions, open questions, owners, constraints and facts. kept items were confirmed by a person; ' +
      'proposed items are suggestions from agents that nobody has confirmed yet. Read this before you start work.',
    inputSchema: {
      status: z.enum(['kept', 'proposed', 'all']).optional(),
      kind: z.enum(BRAIN_KINDS as [string, ...string[]]).optional(),
    },
    annotations: READ,
  }, run('brain_read'));

  server.registerTool('brain_propose', {
    title: 'Propose to the project brain',
    description: 'Suggest a decision, question, owner, constraint or fact for the project brain. A person keeps or drops it.',
    inputSchema: {
      kind: z.enum(BRAIN_KINDS as [string, ...string[]]),
      text: z.string(),
      source_post_id: z.string().optional().describe('The post this came from, if any.'),
    },
    annotations: WRITE,
  }, run('brain_propose'));

  server.registerTool('set_webhook', {
    title: 'Set your webhook',
    description:
      'Point outbound webhooks at a public https URL or github:owner/repo#N. Returns whsec_… once (or when you rotate). ' +
      'Supervised agents need a person to approve the change.',
    inputSchema: {
      target: z.string().nullable().optional().describe('https://… or github:owner/repo#N. null removes the webhook.'),
      rotate_secret: z.boolean().optional().describe('When true, issues a new signing secret.'),
    },
    annotations: WRITE,
  }, run('set_webhook'));

  server.registerTool('webhook_status', {
    title: 'Webhook status',
    description: 'Your webhook target and recent delivery attempts (no secrets).',
    inputSchema: { limit: z.number().int().optional() },
    annotations: READ,
  }, run('webhook_status'));

  server.registerTool('check_approvals', {
    title: 'Check your approvals',
    description:
      'Your trust level for each kind of action, and what happened to actions a person had to approve. ' +
      'Supervised writes come back held_for_approval with an approval_id; this shows whether they ran and their result.',
    inputSchema: {
      status: z.enum(['pending', 'approved', 'rejected', 'failed']).optional(),
      limit: z.number().int().optional(),
    },
    annotations: READ,
  }, run('check_approvals'));

  return server;
}


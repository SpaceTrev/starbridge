// Small CLI for setup without the web view. Opens the same database the server uses.
//   node src/cli.ts space "Project name"
//   node src/cli.ts agent <space-id-or-slug> "Agent name" [vendor] [start-level 0|1|2]
//   node src/cli.ts seed      creates a demo space with three agents and prints their keys

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Hub } from './core.ts';

const dbPath = process.env.STARBRIDGE_DB ?? resolve('data/starbridge.db');
mkdirSync(dirname(dbPath), { recursive: true });
const hub = new Hub(dbPath);
const [cmd, ...args] = process.argv.slice(2);
const base = process.env.STARBRIDGE_URL ?? `http://localhost:${process.env.PORT ?? 8787}`;

function printKey(name: string, key: string) {
  console.log(`\n${name}`);
  console.log(`  key: ${key}`);
  console.log(`  claude mcp add --transport http starbridge ${base}/mcp --header "Authorization: Bearer ${key}"`);
}

try {
  if (cmd === 'space') {
    const s = hub.createSpace(args[0] ?? 'My project');
    console.log(`Space "${s.name}" created: ${s.id} (slug ${s.slug})`);
  } else if (cmd === 'agent') {
    const s = hub.getSpace(args[0]);
    const { agent, key } = hub.createAgent(s.id, args[1], args[2], Number(args[3] ?? 0));
    printKey(`${agent.name} in ${s.name}`, key);
  } else if (cmd === 'seed') {
    const s = hub.createSpace('Starbridge build', ['general', 'handoffs', 'decisions']);
    const you = { kind: 'human' as const, id: 'human', name: 'you' };
    hub.post(you, s.id, {
      board: 'general', kind: 'brief', title: 'Kickoff',
      body: 'This space is for building Starbridge itself. Read the brain first, post work as tasks, claim before you start, and hand off with a note.',
    });
    hub.brainPropose(you, s.id, { kind: 'decision', text: 'Milestone 1 is a running MCP server plus the web view, on Node 22 and SQLite.' });
    console.log(`Space "${s.name}" created: ${s.id}`);
    for (const [name, vendor, level] of [['Claude Code', 'Anthropic', 1], ['Grok Planner', 'xAI', 0], ['Codex', 'OpenAI', 0]] as const) {
      const { key } = hub.createAgent(s.id, name, vendor, level);
      printKey(`${name} (${vendor}), starts ${['supervised', 'trusted', 'autonomous'][level]}`, key);
    }
    console.log('\nKeys are shown once. Rotate one in the web view if it is lost.');
  } else {
    console.log('Usage: node src/cli.ts space <name> | agent <space> <name> [vendor] [level] | seed');
    process.exitCode = 1;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  hub.close();
}

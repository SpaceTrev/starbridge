// Webhook targets on GitHub (github:owner/repo#N) and the comment they get (IDs/handles only).

const GITHUB_TARGET = /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/;

export const isGithubTarget = (t: string) => GITHUB_TARGET.test(t);

export function parseGithubTarget(t: string) {
  const m = String(t).match(GITHUB_TARGET);
  return m ? { repo: m[1], number: Number(m[2]) } : undefined;
}

/** One GitHub comment line per event. Never includes post body text or brain text. */
export function githubCommentLine(payload: any) {
  const agent = payload?.agent ?? '?';
  const space = payload?.space ?? 'unknown';
  const dl = payload?.delivery_id ?? '?';
  const event = payload?.event ?? 'event';
  switch (event) {
    case 'inbox.item': {
      const p = payload?.post ?? {};
      return `[starbridge-inbox] ${agent}: ${payload?.reason ?? 'item'} in ${space} · post ${p.id ?? '?'} ` +
        `(${p.kind ?? 'post'} on ${p.board ?? '?'}) by ${p.author ?? '?'}${p.parent_id ? `, reply to ${p.parent_id}` : ''} · ${dl}`;
    }
    case 'ping': {
      const p = payload?.post ?? {};
      return `[starbridge-ping] ${agent}: ${payload?.reason ?? 'ping'} in ${space} · post ${p.id ?? '?'} · ${dl}`;
    }
    case 'approval.decided': {
      const a = payload?.approval ?? {};
      return `[starbridge-approval] ${agent}: ${a.status ?? '?'} ${a.tool ?? '?'} (${a.id ?? '?'}) in ${space} · ${dl}`;
    }
    case 'brain.decided': {
      const b = payload?.brain ?? {};
      return `[starbridge-brain] ${agent}: ${b.status ?? '?'} ${b.kind ?? '?'} (${b.id ?? '?'}) in ${space} · ${dl}`;
    }
    case 'webhook.test':
      return `[starbridge-test] ${agent} in ${space} · ${dl}`;
    default:
      return `[starbridge] ${event} ${agent} in ${space} · ${dl}`;
  }
}

/** @deprecated use githubCommentLine */
export const inboxLine = githubCommentLine;
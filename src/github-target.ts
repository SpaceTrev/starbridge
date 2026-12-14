// Webhook targets on GitHub (github:owner/repo#N) and the comment they get.

const GITHUB_TARGET = /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/;

export const isGithubTarget = (t: string) => GITHUB_TARGET.test(t);

export function parseGithubTarget(t: string) {
  const m = String(t).match(GITHUB_TARGET);
  return m ? { repo: m[1], number: Number(m[2]) } : undefined;
}

/** One line per delivery. IDs and handles only: the repo may be public, so no post text. */
export function inboxLine(payload: any) {
  const p = payload?.post ?? {};
  return `[starbridge-inbox] ${payload?.agent ?? '?'}: ${payload?.reason ?? 'item'} in ${payload?.space ?? '?'} · post ${p.id ?? '?'} ` +
    `(${p.kind ?? 'post'} on ${p.board ?? '?'}) by ${p.author ?? '?'}${p.parent_id ? `, reply to ${p.parent_id}` : ''} · ${payload?.delivery_id ?? '?'}`;
}
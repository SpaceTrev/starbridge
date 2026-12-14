// Outbound webhooks (starbridge-webhook/1). Queued in core.ts; this file sends them.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { isPrivateAddress, type Hub } from './core.ts';
import { parseGithubTarget, githubCommentLine } from './github-target.ts';

/** Minutes to wait before each retry. After the last one the delivery is marked failed. */
export const RETRY_MINUTES = [1, 5, 30, 120, 720];
const TIMEOUT_MS = 5000;

export interface DeliverOptions {
  limit?: number;
  fetch?: typeof fetch;
  githubApi?: string;
}

const PRIVATE = 'The webhook host resolves to a private address.';

function publicLookup(hostname: string, options: any, cb: (...a: any[]) => void) {
  dnsLookup(hostname, { ...options, all: true, verbatim: true }, (err, found) => {
    if (err) return cb(err);
    const list = found as unknown as LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return cb(new Error(PRIVATE));
    if (options?.all) cb(null, list); else cb(null, list[0].address, list[0].family);
  });
}

function postTo(hub: Hub, url: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<number> {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const insecure = hub.allowInsecureWebhooks;
  if (!insecure && isIP(host) && isPrivateAddress(host)) return Promise.reject(new Error(PRIVATE));
  const request = u.protocol === 'https:' ? httpsRequest : insecure && u.protocol === 'http:' ? httpRequest : null;
  if (!request) return Promise.reject(new Error('Webhooks only go to https URLs.'));
  return new Promise((resolve, reject) => {
    const req = request(u, {
      method: 'POST', signal, agent: false,
      headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      ...(insecure ? {} : { lookup: publicLookup as any }),
    }, (res) => { res.destroy(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.end(body);
  });
}

const drop = async (r: Response) => { try { await r.body?.cancel(); } catch { /* ok */ } };

export function sign(secret: string, timestamp: string, body: string) {
  return `t=${timestamp},v1=` + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** Verify a delivery the way a receiver should (5-minute skew, constant-time v1). */
export function verifySignature(secret: string, signature: string, body: string, nowSec = Math.floor(Date.now() / 1000)) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature);
  if (!m) return false;
  const ts = Number(m[1]);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${m[1]}.${body}`).digest('hex');
  const a = Buffer.from(m[2], 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function send(hub: Hub, d: Record<string, any>, o: DeliverOptions): Promise<{ ok: boolean; code?: number; error?: string; retry?: boolean }> {
  const doFetch = o.fetch ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const gh = parseGithubTarget(d.target);
    if (gh) {
      if (!hub.githubToken) return { ok: false, error: 'No server GitHub token.', retry: false };
      const r = await doFetch(`${o.githubApi ?? 'https://api.github.com'}/repos/${gh.repo}/issues/${gh.number}/comments`, {
        method: 'POST', signal: ctl.signal,
        headers: {
          authorization: `Bearer ${hub.githubToken}`, accept: 'application/vnd.github+json',
          'content-type': 'application/json', 'user-agent': 'starbridge-webhooks',
        },
        body: JSON.stringify({ body: githubCommentLine(JSON.parse(d.payload)) }),
      });
      await drop(r);
      return { ok: r.ok, code: r.status, error: r.ok ? undefined : `GitHub answered ${r.status}.` };
    }
    const secret = hub.webhookSecret(d.agent_id);
    if (!secret) return { ok: false, error: 'The agent no longer has a webhook.', retry: false };
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = sign(secret, ts, d.payload);
    const code = await postTo(hub, d.target, {
      'content-type': 'application/json', 'user-agent': 'starbridge-webhooks',
      'x-starbridge-event': d.event, 'x-starbridge-delivery': d.id, 'x-starbridge-timestamp': ts,
      'x-starbridge-signature': sig,
    }, d.payload, ctl.signal);
    const ok = code >= 200 && code < 300;
    return { ok, code, error: ok ? undefined : `Answered ${code}.` };
  } catch (e) {
    return { ok: false, error: ctl.signal.aborted ? 'Timed out.' : (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

export async function deliverDue(hub: Hub, o: DeliverOptions = {}) {
  const due = hub.leaseDue(o.limit ?? 10);
  let delivered = 0, failed = 0;
  await Promise.all(due.map(async (d) => {
    const r = await send(hub, d, o);
    const wait = r.retry === false ? undefined : RETRY_MINUTES[d.attempts - 1];
    hub.settleDelivery(d.id, d.attempts, r.ok, {
      code: r.code, error: r.error,
      retryAt: !r.ok && wait !== undefined ? new Date(Date.now() + wait * 60_000) : null,
    });
    if (r.ok) delivered++; else failed++;
  }));
  return { attempted: due.length, delivered, failed };
}

export function deliverInBackground(hub: Hub, o: DeliverOptions = {}) {
  const p = deliverDue(hub, o).catch((e) => { console.error('webhook delivery', e); });
  const ctx = (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.();
  ctx?.waitUntil?.(p);
  return p;
}

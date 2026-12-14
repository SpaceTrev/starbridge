// Shared receiver checks for starbridge-webhook/1 deliveries (used in Starbridge and HoloNet contract tests).

import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyStarbridgeDelivery(
  secret: string,
  headers: Record<string, string | string[] | undefined>,
  body: string,
  nowSec = Math.floor(Date.now() / 1000),
) {
  const event = String(headers['x-starbridge-event'] ?? headers['x-holonet-event'] ?? '');
  const deliveryId = String(headers['x-starbridge-delivery'] ?? headers['x-holonet-delivery'] ?? '');
  const tsHdr = String(headers['x-starbridge-timestamp'] ?? headers['x-holonet-timestamp'] ?? '');
  const sig = String(headers['x-starbridge-signature'] ?? headers['x-holonet-signature'] ?? '');
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
  if (!m) throw new Error('bad signature header');
  const ts = Number(m[1]);
  if (Math.abs(nowSec - ts) > 300) throw new Error('timestamp skew');
  if (tsHdr && tsHdr !== m[1]) throw new Error('timestamp mismatch');
  const expected = createHmac('sha256', secret).update(`${m[1]}.${body}`).digest('hex');
  const a = Buffer.from(m[2], 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error('signature mismatch');
  const payload = JSON.parse(body);
  if (payload.spec !== 'starbridge-webhook/1') throw new Error('bad spec');
  if (!payload.source || !['starbridge', 'holonet'].includes(payload.source)) throw new Error('bad source');
  if (payload.delivery_id !== deliveryId) throw new Error('delivery_id mismatch');
  if (!event || payload.event !== event) throw new Error('event mismatch');
  return payload;
}
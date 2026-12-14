// Validates a webhook payload against a canonical starbridge-webhook/1 fixture (shape only).

import assert from 'node:assert/strict';

const TOKEN = /^\$[a-z_]+$/;

function checkValue(sample: unknown, actual: unknown, path: string) {
  if (sample === null || (typeof sample === 'string' && sample === '$nullable')) {
    assert.ok(actual === null || typeof actual === 'string' || typeof actual === 'undefined', path);
    return;
  }
  if (typeof sample === 'string' && TOKEN.test(sample)) {
    assert.equal(typeof actual, 'string', `${path} type`);
    if (sample === '$iso') assert.ok(!Number.isNaN(Date.parse(actual as string)), `${path} iso`);
    if (sample === '$dl') assert.match(actual as string, /^dl_/, path);
    if (sample === '$po') assert.match(actual as string, /^po_/, path);
    if (sample === '$ap') assert.match(actual as string, /^ap_/, path);
    if (sample === '$br') assert.match(actual as string, /^br_/, path);
    return;
  }
  if (typeof sample === 'object' && sample && !Array.isArray(sample)) {
    assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${path} object`);
    const keys = Object.keys(sample as object).sort();
    assert.deepEqual(Object.keys(actual as object).sort(), keys, `${path} keys`);
    for (const k of keys) checkValue((sample as any)[k], (actual as any)[k], `${path}.${k}`);
    return;
  }
  assert.deepEqual(actual, sample, path);
}

export function assertMatchesFixture(fixture: unknown, payload: unknown) {
  checkValue(fixture, payload, 'payload');
}
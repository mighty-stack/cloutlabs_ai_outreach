'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { verifySignature, createWebhookHandler } = require('../lib/webhook');

// Same algorithm as the engine's signature(): t=<unix>,v1=<hex HMAC-SHA256 of "t.body">
const sign = (secret, body, at = Math.floor(Date.now() / 1000)) => `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
const SECRET = 'whsec_test_secret';
const body = JSON.stringify({ id: 'e1', type: 'outreach.lead_created', site_user: 'u1', data: { lead_id: 'L1' } });

test('accepts a good signature, rejects tampering, wrong secret, and old timestamps', () => {
  assert.equal(verifySignature(body, sign(SECRET, body), SECRET), true);
  assert.equal(verifySignature(`${body} `, sign(SECRET, body), SECRET), false);
  assert.equal(verifySignature(body, sign('other', body), SECRET), false);
  const old = Math.floor(Date.now() / 1000) - 3600;
  assert.equal(verifySignature(body, sign(SECRET, body, old), SECRET), false);
  assert.equal(verifySignature(body, undefined, SECRET), false);
  assert.equal(verifySignature(body, 'garbage', SECRET), false);
});

function call(handler, { raw = body, header } = {}) {
  return new Promise((resolve) => {
    const req = { body: Buffer.from(raw), get: (h) => (h.toLowerCase() === 'x-ijobs-signature' ? header : undefined) };
    const res = { status(code) { this.code = code; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
    handler(req, res);
  });
}

test('handler checks the signature, then runs onEvent once per event id', async () => {
  const events = [];
  const handler = createWebhookHandler({ secret: SECRET, onEvent: async (e) => { events.push(e); } });
  assert.equal((await call(handler, { header: 'bad' })).code, 401);
  assert.equal((await call(handler, { header: sign(SECRET, body) })).code, 200);
  assert.equal((await call(handler, { header: sign(SECRET, body) })).code, 200); // repeat: acknowledged, not run again
  assert.equal(events.length, 1);
  assert.equal(events[0].data.lead_id, 'L1');
});

test('a failing handler returns 500 so the engine retries, and the event is not marked as done', async () => {
  let n = 0;
  const handler = createWebhookHandler({ secret: SECRET, onEvent: async () => { n += 1; if (n === 1) throw new Error('db down'); } });
  assert.equal((await call(handler, { header: sign(SECRET, body) })).code, 500);
  assert.equal((await call(handler, { header: sign(SECRET, body) })).code, 200);
  assert.equal(n, 2);
});

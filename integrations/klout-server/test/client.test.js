'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { OutreachClient, OutreachError } = require('../lib/outreachClient');

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  fn.calls = calls;
  return fn;
}

test('sends the site key, JSON body and the right path', async () => {
  const f = fakeFetch([{ status: 200, body: { ok: true } }]);
  const c = new OutreachClient({ baseUrl: 'https://engine.example/', siteKey: 'sk_test', fetchImpl: f });
  await c.upsertCreator('abc 123', { name: 'Ada', consent: { given: true, version: 'v1' } });
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://engine.example/v1/outreach/creators/abc%20123');
  assert.equal(init.method, 'PUT');
  assert.equal(init.headers['x-site-key'], 'sk_test');
  assert.equal(init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(init.body), { name: 'Ada', consent: { given: true, version: 'v1' } });
});

test('GET has no body or content-type; 204 returns null', async () => {
  const f = fakeFetch([{ status: 200, body: { leads: [] } }, { status: 204 }]);
  const c = new OutreachClient({ baseUrl: 'https://e.example', siteKey: 'k', fetchImpl: f });
  await c.leads('1');
  assert.equal(f.calls[0].init.body, undefined);
  assert.equal(f.calls[0].init.headers['content-type'], undefined);
  assert.equal(await c.deleteCreator('1'), null);
});

test('engine problems become OutreachError with the stable code', async () => {
  const f = fakeFetch([{ status: 403, body: { code: 'locked', title: 'This needs the Pro plan' } }]);
  const c = new OutreachClient({ baseUrl: 'https://e.example', siteKey: 'k', fetchImpl: f });
  await assert.rejects(() => c.lead('1', 'L1'), (e) => e instanceof OutreachError && e.status === 403 && e.code === 'locked');
});

test('consent and webhook helpers use the expected requests', async () => {
  const f = fakeFetch([{ status: 200, body: {} }, { status: 201, body: { secret: 'whsec_x' } }]);
  const c = new OutreachClient({ baseUrl: 'https://e.example', siteKey: 'k', fetchImpl: f });
  await c.setConsent('9', false);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { given: false });
  await c.registerWebhook('https://app.example/webhooks/outreach');
  assert.equal(f.calls[1].url, 'https://e.example/v1/partner/webhooks');
  assert.deepEqual(JSON.parse(f.calls[1].init.body).events, ['outreach.lead_created', 'outreach.batch_sent']);
});

test('refuses to start without a base URL or key', () => {
  assert.throws(() => new OutreachClient({ siteKey: 'k' }));
  assert.throws(() => new OutreachClient({ baseUrl: 'https://e.example' }));
});

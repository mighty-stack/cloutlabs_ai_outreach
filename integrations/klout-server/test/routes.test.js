'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentRouter } = require('../routes/agent');
const { OutreachError } = require('../lib/outreachClient');
const { mapCreator } = require('../lib/mapCreator');

// A tiny stand-in for express, so these tests need no dependencies.
function fakeExpress() {
  const routes = {};
  const router = { use() {}, get: (p, h) => (routes[`GET ${p}`] = h), post: (p, h) => (routes[`POST ${p}`] = h), put: (p, h) => (routes[`PUT ${p}`] = h), patch: (p, h) => (routes[`PATCH ${p}`] = h), delete: (p, h) => (routes[`DELETE ${p}`] = h) };
  return { express: { Router: () => router, json: () => () => {} }, routes };
}
const run = (handler, req) => new Promise((resolve) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
  handler({ user: { id: 'u1' }, params: {}, body: {}, ...req }, res);
});

test('relays to the engine for the logged-in creator only', async () => {
  const { express, routes } = fakeExpress();
  const calls = [];
  createAgentRouter({ express, client: { summary: async (id) => { calls.push(id); return { leads: 2 }; } } });
  const r = await run(routes['GET /summary'], { body: { creatorId: 'someone-else' } });
  assert.deepEqual(r, { code: 200, body: { leads: 2 } });
  assert.deepEqual(calls, ['u1']);
  assert.equal((await run(routes['GET /summary'], { user: null })).code, 401);
});

test('a locked action becomes 402 with upgrade: true', async () => {
  const { express, routes } = fakeExpress();
  const client = { lead: async () => { throw new OutreachError(403, { code: 'locked', title: 'This needs the Pro plan' }); } };
  createAgentRouter({ express, client });
  const r = await run(routes['GET /leads/:leadId'], { params: { leadId: 'L1' } });
  assert.equal(r.code, 402);
  assert.equal(r.body.upgrade, true);
  assert.equal(r.body.error, 'locked');
});

test('an unknown creator is synced once, then the call is retried', async () => {
  const { express, routes } = fakeExpress();
  let synced = 0; let tries = 0;
  const client = { summary: async () => { tries += 1; if (tries === 1) throw new OutreachError(404, { code: 'creator_not_found' }); return { ok: true }; } };
  createAgentRouter({ express, client, syncCreator: async () => { synced += 1; } });
  const r = await run(routes['GET /summary'], {});
  assert.equal(r.code, 200);
  assert.equal(synced, 1);
  assert.equal(tries, 2);
});

test('engine down gives 502; consent only counts when given is exactly true', async () => {
  const { express, routes } = fakeExpress();
  const seen = [];
  const client = { summary: async () => { throw new TypeError('fetch failed'); }, setConsent: async (id, given) => { seen.push(given); return {}; } };
  createAgentRouter({ express, client });
  assert.equal((await run(routes['GET /summary'], {})).code, 502);
  await run(routes['PUT /consent'], { body: { given: 'yes' } });
  await run(routes['PUT /consent'], { body: { given: true } });
  assert.deepEqual(seen, [false, true]);
});

test('mapCreator picks fields from common names, cleans them, adds the profile link, and never sets consent', () => {
  const out = mapCreator({ _id: 'c9', fullName: 'Ada Obi', category: 'food', location: { city: 'Lagos', country: 'Nigeria' }, followersCount: '12,000', score: 87.6, tags: ['a', 'b', 'c', 'd', 'e', 'f'] }, { profileUrlBase: 'https://www.cloutlabs.name.ng/creators/' });
  assert.equal(out.name, 'Ada Obi');
  assert.equal(out.niche, 'food');
  assert.equal(out.city, 'Lagos');
  assert.equal(out.followers, 12000);
  assert.equal(out.clout_score, 88);
  assert.equal(out.secondary_niches.length, 5);
  assert.equal(out.profile_url, 'https://www.cloutlabs.name.ng/creators/c9');
  assert.equal('consent' in out, false);
});

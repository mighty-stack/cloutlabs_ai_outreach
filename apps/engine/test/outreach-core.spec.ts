import {
  allocate, agentState, buildBatches, canDo, composeEmail, dailyCap, interactionTier, looksLikeUnsubscribe, makeToken,
  preSendCheck, publicFacts, rampWeek, scoreMatch, sortOutreachReply, validateDraft, verifyToken, buildPitchPrompt, shortNumber,
} from '../src/outreach/core';
import type { Brand, Creator } from '../src/outreach/core';

/** Pure logic of the CloutLabs outreach agent: no database, Redis or network. */

const D = (s: string) => new Date(s);

describe('warm-up ramp', () => {
  it('follows the schedule by week', () => {
    expect(rampWeek('2026-12-01', D('2026-12-01'))).toBe(1);
    expect(dailyCap({ startDate: '2026-12-01', now: D('2026-12-02') }).cap).toBe(30);
    expect(dailyCap({ startDate: '2026-12-01', now: D('2026-12-09') }).cap).toBe(100);
    expect(dailyCap({ startDate: '2026-12-01', now: D('2027-03-01') }).cap).toBe(1000);
  });

  it('throttles on bounces, pauses on complaints, obeys the kill switch, ignores tiny samples', () => {
    const base = { startDate: '2026-12-01', now: D('2027-03-01') };
    expect(dailyCap({ ...base, stats: { sent: 1000, bounces: 50 } }).cap).toBe(500);
    expect(dailyCap({ ...base, stats: { sent: 1000, bounces: 1, complaints: 2 } }).reason).toBe('throttled');
    expect(dailyCap({ ...base, stats: { sent: 1000, complaints: 4 } }).cap).toBe(0);
    expect(dailyCap({ ...base, killSwitch: true }).cap).toBe(0);
    expect(dailyCap({ ...base, stats: { sent: 10, bounces: 5 } }).cap).toBe(1000);
  });
});

describe('provider allocation', () => {
  const providers = [
    { name: 'a', dailyLimit: 100, sentToday: 0 },
    { name: 'b', dailyLimit: 10, sentToday: 0 },
    { name: 'c', dailyLimit: 100, sentToday: 0, healthy: false },
  ];
  it('is round-robin and respects per-provider and global caps', () => {
    const r = allocate({ providers, globalCap: 500, requested: 60 });
    expect(r.total).toBe(60);
    expect(r.allocations).toEqual([{ provider: 'a', count: 50 }, { provider: 'b', count: 10 }]);
    expect(allocate({ providers, globalCap: 30, alreadySentToday: 25, requested: 60 }).total).toBe(5);
  });
});

const now = D('2026-12-20');
const fresh: Creator = { id: 'c1', name: 'F', createdAt: '2026-12-18', consentAt: '2026-12-18' };
const old: Creator = { id: 'c2', name: 'O', createdAt: '2026-12-01', consentAt: '2026-12-01' };

describe('lock rules', () => {
  it('allows interaction in the free window, blocks it after, and Pro unlocks it', () => {
    expect(interactionTier(fresh, now)).toBe('free_window');
    expect(canDo(fresh, 'reply_to_brand', now).allowed).toBe(true);
    expect(interactionTier(old, now)).toBe('locked');
    expect(canDo(old, 'reply_to_brand', now)).toEqual({ allowed: false, reason: 'locked', upgrade: true });
    expect(canDo({ ...old, plan: 'pro', planExpiresAt: '2027-01-01' }, 'reply_to_brand', now).allowed).toBe(true);
    expect(canDo({ ...old, plan: 'pro', planExpiresAt: '2026-12-10' }, 'reply_to_brand', now).allowed).toBe(false);
  });

  it('never paywalls confirm, pause, delete or withdrawing consent', () => {
    for (const a of ['view_summary', 'confirm_available', 'pause_agent', 'delete_data', 'withdraw_consent']) {
      expect(canDo(old, a, now).allowed).toBe(true);
    }
    expect(canDo(old, 'something_else', now).allowed).toBe(false);
  });

  it('keeps outreach running after the lock, but not without consent, when paused or deleted', () => {
    expect(agentState(old)).toBe('active');
    expect(agentState({ ...old, consentAt: null })).toBe('no_consent');
    expect(agentState({ ...old, agentPaused: true })).toBe('paused');
    expect(agentState({ ...old, deletedAt: '2026-12-19' })).toBe('deleted');
  });
});

const mk = (id: string, niche: string, city: string, extra: Partial<Creator> = {}): Creator => ({
  id, name: `Creator ${id}`, niche, city, country: 'NG', score: 50, createdAt: '2026-12-01', consentAt: '2026-12-01', ...extra,
});
const brand = (id: string, category: string, city: string, extra: Partial<Brand> = {}): Brand => ({
  id, name: `Brand ${id}`, category, city, country: 'NG', contactEmail: `${id}@x.com`, ...extra,
});

describe('matching', () => {
  it('weights niche and city most', () => {
    const s1 = scoreMatch(mk('a', 'food', 'lagos'), brand('b', 'food', 'lagos'));
    const s2 = scoreMatch(mk('a', 'fashion', 'abuja'), brand('b', 'food', 'lagos'));
    expect(s1).toBeGreaterThanOrEqual(80);
    expect(s2).toBeLessThan(40);
  });

  it('makes batches of at most 3 creators and skips suppressed, cooling-down, unverified and non-consenting', () => {
    const creators = ['1', '2', '3', '4', '5'].map((i) => mk(i, 'food', 'lagos'));
    creators.push(mk('x', 'food', 'lagos', { consentAt: null }));
    const brands = [
      brand('ok', 'food', 'lagos'),
      brand('sup', 'food', 'lagos'),
      brand('cool', 'food', 'lagos', { lastContactedAt: '2026-12-15' }),
      brand('bad', 'food', 'lagos', { emailVerified: false }),
    ];
    const out = buildBatches({ brands, creators, suppressed: new Set(['sup@x.com']), now });
    expect(out).toHaveLength(1);
    expect(out[0].brand.id).toBe('ok');
    expect(out[0].creators).toHaveLength(3);
    expect(out[0].creators.some((c) => c.id === 'x')).toBe(false);
  });

  it('rotates creators across brands', () => {
    const creators = ['1', '2', '3', '4', '5', '6'].map((i) => mk(i, 'food', 'lagos'));
    const brands = ['b1', 'b2'].map((i) => brand(i, 'food', 'lagos'));
    const ids = buildBatches({ brands, creators, now }).flatMap((b) => b.creators.map((c) => c.id));
    expect(new Set(ids).size).toBe(6);
  });
});

const creators: Creator[] = [{ id: 'a', name: 'Ada Obi', niche: 'food', city: 'Lagos', followers: '12k', profileUrl: 'https://www.cloutlabs.name.ng/c/ada' }];
const biz: Brand = { id: 'b', name: 'Mama Put', category: 'restaurant', city: 'Lagos', website: 'https://mamaput.example' };
const good = { subject: 'Food creator in Lagos for Mama Put', body: 'Hi, Ada Obi is a food creator in Lagos with about 12k followers. See her profile: https://www.cloutlabs.name.ng/c/ada. Reply if you would like an introduction.' };

describe('draft guardrails', () => {
  it('accepts a grounded draft', () => {
    expect(validateDraft({ draft: good, creators, brand: biz })).toEqual({ ok: true, problems: [] });
  });

  it('rejects invented numbers, unknown links, hype and missing names', () => {
    const bad = { subject: 'Guaranteed viral results', body: 'Our creator got 500k views and 80% more sales. Visit https://evil.example now.' };
    const r = validateDraft({ draft: bad, creators, brand: biz });
    expect(r.ok).toBe(false);
    const joined = r.problems.join(' | ');
    expect(joined).toMatch(/forbidden phrase/);
    expect(joined).toMatch(/number not in provided facts/);
    expect(joined).toMatch(/url not provided/);
    expect(joined).toMatch(/no creator named/);
  });

  it('adds the disclosure, an unsubscribe link and one-click headers in code', () => {
    const e = composeEmail({ draft: good, creators, unsubscribeUrl: 'https://x.test/u/1', mailingAddress: '1 Example St' });
    expect(e.text).toMatch(/on behalf of Ada Obi/);
    expect(e.text).toMatch(/Unsubscribe: https:\/\/x\.test\/u\/1/);
    expect(e.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('holds sends in the right order', () => {
    const s = new Set(['no@x.com']);
    const base = { email: 'a@x.com', suppressed: s, capLeft: 5, sentSoFar: 100 };
    expect(preSendCheck(base)).toEqual({ send: true });
    expect(preSendCheck({ ...base, killSwitch: true })).toEqual({ send: false, hold: 'kill_switch' });
    expect(preSendCheck({ ...base, email: 'NO@x.com' })).toEqual({ send: false, hold: 'suppressed' });
    expect(preSendCheck({ ...base, capLeft: 0 })).toEqual({ send: false, hold: 'cap_reached' });
    expect(preSendCheck({ ...base, sentSoFar: 3 })).toEqual({ send: false, hold: 'needs_review' });
    expect(preSendCheck({ ...base, sentSoFar: 3, approved: true })).toEqual({ send: true });
  });

  it('writes follower counts the way people say them', () => {
    expect(shortNumber(12000)).toBe('12k');
    expect(shortNumber(1500000)).toBe('1.5m');
    expect(shortNumber(950)).toBe('950');
    const f = publicFacts({ id: 'z', name: 'Z', followers: 12000, tone: 'playful' });
    expect(f.followersShort).toBe('12k');
    expect(f.tone).toBe('playful');
    const ok = validateDraft({ draft: { subject: 'Creator for Mama Put', body: 'Z has about 12k followers and is playful. Reply for an introduction to Z.' }, creators: [{ id: 'z', name: 'Z', followers: 12000 }], brand: biz });
    expect(ok.ok).toBe(true);
  });

  it('never sends private fields to the model', () => {
    const p = buildPitchPrompt({ brand: biz, creators: [{ ...creators[0], ...({ email: 'secret@x.com', phone: '0800' } as object) }] });
    expect(p.user).not.toContain('secret@x.com');
    expect(p.user).not.toContain('0800');
    expect(Object.keys(publicFacts(creators[0]))).toContain('profileUrl');
  });
});

describe('unsubscribe tokens', () => {
  it('verify, reject tampering, and refuse short secrets', () => {
    const secret = 'x'.repeat(40);
    const t = makeToken('Boss@Shop.com', secret);
    expect(verifyToken(t, secret)).toBe('boss@shop.com');
    expect(verifyToken(`${t}a`, secret)).toBeNull();
    expect(verifyToken(t, 'y'.repeat(40))).toBeNull();
    expect(() => makeToken('a@b.c', 'short')).toThrow();
  });
});

describe('reply rules', () => {
  it('catches opt-outs in code before any AI', () => {
    for (const t of ['Please remove me from your list', 'STOP emailing us', 'unsubscribe', "don't contact us again"]) {
      expect(looksLikeUnsubscribe(t)).toBe(true);
      expect(sortOutreachReply('Re: intro', t)).toBe('unsubscribe');
    }
    expect(looksLikeUnsubscribe('Sounds great, please introduce us')).toBe(false);
  });

  it('sorts common replies', () => {
    expect(sortOutreachReply('Re: Mama Put', 'Sounds great, please introduce us to Ada.')).toBe('interested');
    expect(sortOutreachReply('Re: Mama Put', 'Thanks but we are not interested right now.')).toBe('not_now');
    expect(sortOutreachReply('Automatic reply: Mama Put', 'I am out of office until Monday.')).toBe('out_of_office');
    expect(sortOutreachReply('Re: Mama Put', 'How much does she charge for a reel?')).toBe('question');
    expect(sortOutreachReply('Re: Mama Put', 'Noted.')).toBeNull();
  });
});

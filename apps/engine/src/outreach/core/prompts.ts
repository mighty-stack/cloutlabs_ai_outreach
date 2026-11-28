import type { Brand, Creator } from './types';

/** 12000 becomes "12k", 1500000 becomes "1.5m", so the model's natural wording still passes the number check. */
export function shortNumber(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1_000) return `${+(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** Only these fields ever reach the model. No emails, phone numbers or internal ids. */
export function publicFacts(c: Creator): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  const pick: [string, unknown][] = [
    ['name', c.name], ['niche', c.niche], ['secondaryNiches', c.secondaryNiches?.length ? c.secondaryNiches : undefined],
    ['city', c.city], ['country', c.country], ['followers', c.followers], ['engagementRate', c.engagementRate],
    ['completedGigs', c.completedGigs], ['startingRate', c.minRate], ['portfolioUrl', c.portfolioUrl], ['profileUrl', c.profileUrl],
    ['tone', c.tone],
  ];
  for (const [k, v] of pick) if (v !== undefined && v !== null && v !== '') f[k] = v;
  if (typeof c.followers === 'number' && c.followers >= 1000) f.followersShort = shortNumber(c.followers);
  if (c.platforms?.length) f.platforms = c.platforms.map((p) => ({ name: p.name, handle: p.handle, followers: p.followers }));
  return f;
}

export function brandFacts(b: Brand): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  const pick: [string, unknown][] = [['name', b.name], ['category', b.category], ['city', b.city], ['country', b.country], ['website', b.website]];
  for (const [k, v] of pick) if (v) f[k] = v;
  return f;
}

export const PITCH_SYSTEM = `You write short, honest outreach emails from CloutLabs, a creator platform, to a small business.
The email introduces up to 3 creators who fit the business.

Rules:
- Use ONLY the facts provided. Never invent numbers, clients, results, prices, awards or claims.
- If a fact is missing, leave it out. Do not guess.
- 70 to 120 words. Friendly, plain, specific to the business. No hype, no fake urgency, no emoji.
- Mention each creator by name with one relevant fact and include their profile link if provided.
- If a creator has a tone (friendly, professional or playful), match it lightly, but stay plain and honest.
- One clear, low-pressure ask: reply if they'd like an introduction.
- Do NOT write a signature, unsubscribe line or disclosure. The system adds them.
- Return JSON only: {"subject": string, "body": string}`;

export function buildPitchPrompt(input: { brand: Brand; creators: Creator[] }): { system: string; user: string } {
  return {
    system: PITCH_SYSTEM,
    user: JSON.stringify({ business: brandFacts(input.brand), creators: input.creators.map(publicFacts) }, null, 2),
  };
}

export const CLASSIFIER_SYSTEM = `You classify a business's reply to a creator-introduction email.
Labels: interested, not_now, question, unsubscribe, out_of_office, other.
Use "unsubscribe" for any request to stop, remove, or not be contacted.
Return JSON only: {"label": string, "confidence": number between 0 and 1, "summary": string under 25 words}`;

export const buildClassifyPrompt = (replyText: string): { system: string; user: string } => ({
  system: CLASSIFIER_SYSTEM,
  user: String(replyText).slice(0, 4000),
});

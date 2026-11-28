import { brandFacts, publicFacts } from './prompts';
import type { Brand, Creator, Draft } from './types';

const FORBIDDEN: RegExp[] = [
  /guarantee[ds]?/i, /100\s?%/, /act now/i, /limited time/i, /risk[- ]free/i,
  /\bearn \$/i, /\bmake money\b/i, /go viral/i, /\bfree money\b/i,
];
const norm = (s: string): string => s.toLowerCase().replace(/[\s,]/g, '');
const urlsIn = (text: string): string[] => text.match(/https?:\/\/[^\s)>\]]+/gi) ?? [];
const trimUrl = (u: string): string => u.replace(/[.,;]+$/, '').replace(/\/$/, '');

export interface Validation { ok: boolean; problems: string[] }

/**
 * Checks an AI draft against the facts it was given. A rejected draft is regenerated once, then
 * held for a person; it is never sent.
 */
export function validateDraft(input: { draft: unknown; creators: Creator[]; brand: Brand; maxWords?: number }): Validation {
  const { creators, brand, maxWords = 160 } = input;
  const d = input.draft as Partial<Draft> | null | undefined;
  if (!d || typeof d.subject !== 'string' || typeof d.body !== 'string') {
    return { ok: false, problems: ['draft must have string subject and body'] };
  }
  const problems: string[] = [];
  const text = `${d.subject}\n${d.body}`;
  if (d.subject.length > 90) problems.push('subject too long');
  if (d.body.trim().split(/\s+/).length > maxWords) problems.push('body too long');
  for (const re of FORBIDDEN) if (re.test(text)) problems.push(`forbidden phrase: ${re}`);

  const factsBlob = norm(JSON.stringify([creators.map(publicFacts), brandFacts(brand)]));
  for (const tok of text.match(/\d[\d,.]*\s?(?:k|m|%)?/gi) ?? []) {
    const t = norm(tok).replace(/[.,]$/, '');
    if (/^\d{1,2}$/.test(t) && Number(t) <= 10) continue; // small counts like "3 creators"
    if (!factsBlob.includes(t)) problems.push(`number not in provided facts: ${tok.trim()}`);
  }

  const allowed = new Set(
    [...creators.flatMap((c) => [c.profileUrl, c.portfolioUrl]), brand.website].filter((u): u is string => !!u).map(trimUrl),
  );
  for (const url of urlsIn(text)) if (!allowed.has(trimUrl(url))) problems.push(`url not provided: ${url}`);

  const lower = d.body.toLowerCase();
  if (!creators.some((c) => c.name && lower.includes(c.name.toLowerCase()))) problems.push('no creator named');
  return { ok: problems.length === 0, problems };
}

export interface ComposedEmail { subject: string; text: string; headers: Record<string, string> }

/** The disclosure and unsubscribe line are added by code, never by the model. */
export function composeEmail(input: {
  draft: Draft; creators: Creator[]; unsubscribeUrl: string; orgName?: string; mailingAddress?: string;
}): ComposedEmail {
  const { draft, creators, unsubscribeUrl, orgName = 'CloutLabs', mailingAddress } = input;
  const names = creators.map((c) => c.name).join(', ');
  const footer = [
    '--',
    `Sent by ${orgName} on behalf of ${names}, using an AI-assisted outreach tool.`,
    `Not interested? Unsubscribe: ${unsubscribeUrl}`,
    mailingAddress,
  ].filter(Boolean).join('\n');
  return {
    subject: draft.subject.trim(),
    text: `${draft.body.trim()}\n\n${footer}`,
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

export type Hold = 'kill_switch' | 'suppressed' | 'bounced' | 'cap_reached' | 'needs_review';

/** The last gate before every send. */
export function preSendCheck(input: {
  email: string; suppressed: ReadonlySet<string>; killSwitch?: boolean; capLeft: number; sentSoFar?: number;
  manualReviewFirstN?: number; approved?: boolean; bounced?: boolean;
}): { send: true } | { send: false; hold: Hold } {
  const { email, suppressed, killSwitch = false, capLeft, sentSoFar = 0, manualReviewFirstN = 50, approved = false, bounced = false } = input;
  if (killSwitch) return { send: false, hold: 'kill_switch' };
  if (suppressed.has(String(email).trim().toLowerCase())) return { send: false, hold: 'suppressed' };
  if (bounced) return { send: false, hold: 'bounced' };
  if (capLeft <= 0) return { send: false, hold: 'cap_reached' };
  if (sentSoFar < manualReviewFirstN && !approved) return { send: false, hold: 'needs_review' };
  return { send: true };
}

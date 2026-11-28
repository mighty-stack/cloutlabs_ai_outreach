import { OUTREACH_DEFAULTS } from './config';
import { outreachActive } from './lock';
import type { Batch, Brand, Creator } from './types';

const DAY = 86_400_000;
const norm = (s: unknown): string => (s ?? '').toString().trim().toLowerCase();

/** 0-100. Plain scoring, no AI: niche 50, location 25, budget 15, creator score 10. */
export function scoreMatch(creator: Creator, brand: Brand): number {
  let score = 0;
  const wanted = (brand.nichesWanted?.length ? brand.nichesWanted : [brand.category]).map(norm).filter(Boolean);
  const primary = norm(creator.niche);
  const secondary = (creator.secondaryNiches ?? []).map(norm);
  if (primary && wanted.includes(primary)) score += 50;
  else if (wanted.some((w) => secondary.includes(w))) score += 35;

  if (norm(creator.city) && norm(creator.city) === norm(brand.city)) score += 25;
  else if (norm(creator.country) && norm(creator.country) === norm(brand.country)) score += 10;

  if (brand.budgetMax == null || creator.minRate == null) score += 7;
  else if (creator.minRate <= brand.budgetMax) score += 15;

  score += Math.round(((creator.score ?? 0) / 100) * 10);
  return Math.min(100, score);
}

export function eligibleBrand(brand: Brand, opts: { suppressed: ReadonlySet<string>; now: Date; cooldownDays: number }): boolean {
  const email = norm(brand.contactEmail);
  if (!email || brand.emailVerified === false || brand.bouncedAt) return false;
  if (opts.suppressed.has(email) || brand.unsubscribedAt) return false;
  if (brand.lastContactedAt && new Date(opts.now).getTime() - new Date(brand.lastContactedAt).getTime() < opts.cooldownDays * DAY) return false;
  return true;
}

export interface BuildBatchesInput {
  brands: Brand[];
  creators: Creator[];
  suppressed?: ReadonlySet<string>;
  now?: Date;
  limit?: number;
  perBrand?: number;
  cooldownDays?: number;
  minScore?: number;
}

/**
 * One batch = one brand plus up to N matched creators. Best brands first; creators with fewer
 * recent placements get a fairness boost so exposure is shared out.
 */
export function buildBatches(input: BuildBatchesInput): Batch[] {
  const {
    brands, creators, suppressed = new Set<string>(), now = new Date(), limit = 100,
    perBrand = OUTREACH_DEFAULTS.maxCreatorsPerBrandEmail, cooldownDays = OUTREACH_DEFAULTS.brandCooldownDays,
    minScore = OUTREACH_DEFAULTS.minMatchScore,
  } = input;
  const active = creators.filter(outreachActive);
  const placements = new Map<string, number>(active.map((c) => [c.id, c.recentPlacements ?? 0]));

  // Pass 1: rank brands by how well their best creators fit.
  const ranked: { brand: Brand; priority: number }[] = [];
  for (const brand of brands) {
    if (!eligibleBrand(brand, { suppressed, now, cooldownDays })) continue;
    const top = active
      .map((c) => ({ c, s: scoreMatch(c, brand) }))
      .filter((x) => x.s >= minScore)
      .sort((a, b) => b.s - a.s)
      .slice(0, perBrand);
    if (!top.length) continue;
    ranked.push({ brand, priority: top.reduce((t, x) => t + x.s, 0) / top.length });
  }
  ranked.sort((a, b) => b.priority - a.priority);

  // Pass 2: assign creators with a fairness penalty for recent placements.
  const batches: Batch[] = [];
  for (const { brand, priority } of ranked) {
    if (batches.length >= limit) break;
    const picks = active
      .map((c) => ({ c, s: scoreMatch(c, brand) }))
      .filter((x) => x.s >= minScore)
      .map((x) => ({ ...x, eff: x.s - 3 * (placements.get(x.c.id) ?? 0) }))
      .sort((a, b) => b.eff - a.eff || String(a.c.id).localeCompare(String(b.c.id)))
      .slice(0, perBrand);
    if (!picks.length) continue;
    for (const p of picks) placements.set(p.c.id, (placements.get(p.c.id) ?? 0) + 1);
    batches.push({ brand, creators: picks.map((p) => p.c), scores: picks.map((p) => p.s), priority });
  }
  return batches;
}

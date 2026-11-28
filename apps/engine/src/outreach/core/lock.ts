import { OUTREACH_DEFAULTS } from './config';
import type { Creator } from './types';

const DAY = 86_400_000;

/** Always free. Never paywall stopping the agent, withdrawing consent or deleting data. */
export const FREE_ALWAYS: ReadonlySet<string> = new Set([
  'give_consent', 'withdraw_consent', 'pause_agent', 'resume_agent', 'delete_data',
  'view_summary', 'confirm_available', 'edit_basic_profile',
]);

/** Interaction: free during the free window and on Pro, locked afterwards. */
export const PRO_ONLY: ReadonlySet<string> = new Set([
  'edit_pitch', 'edit_targets', 'approve_drafts', 'reply_to_brand',
  'view_brand_contacts', 'view_threads', 'priority_boost',
]);

export type AgentState = 'active' | 'paused' | 'no_consent' | 'deleted';
export type Tier = 'pro' | 'free_window' | 'locked';

export function freeWindowEnd(c: Pick<Creator, 'freeWindowEndsAt' | 'createdAt'>, freeWindowDays: number = OUTREACH_DEFAULTS.freeWindowDays): Date {
  if (c.freeWindowEndsAt) return new Date(c.freeWindowEndsAt);
  return new Date(new Date(c.createdAt ?? 0).getTime() + freeWindowDays * DAY);
}

/** Is the agent allowed to run outreach for this creator? Independent of paying. */
export function agentState(c: Pick<Creator, 'deletedAt' | 'consentAt' | 'agentPaused'>): AgentState {
  if (c.deletedAt) return 'deleted';
  if (!c.consentAt) return 'no_consent';
  if (c.agentPaused) return 'paused';
  return 'active';
}

export const outreachActive = (c: Pick<Creator, 'deletedAt' | 'consentAt' | 'agentPaused'>): boolean => agentState(c) === 'active';

/** What can the creator DO in the app? Outreach itself keeps running in every tier. */
export function interactionTier(c: Creator, now: Date = new Date(), freeWindowDays: number = OUTREACH_DEFAULTS.freeWindowDays): Tier {
  const n = new Date(now);
  if (c.plan === 'pro' && (!c.planExpiresAt || new Date(c.planExpiresAt) > n)) return 'pro';
  if (n < freeWindowEnd(c, freeWindowDays)) return 'free_window';
  return 'locked';
}

export type CanDo = { allowed: true; tier?: Tier } | { allowed: false; reason: 'deleted' | 'unknown_action' | 'locked'; upgrade?: true };

/** The server-side gate. Call it in the API; never rely on hidden buttons. */
export function canDo(c: Creator, action: string, now: Date = new Date(), freeWindowDays: number = OUTREACH_DEFAULTS.freeWindowDays): CanDo {
  if (c.deletedAt) return { allowed: false, reason: 'deleted' };
  if (FREE_ALWAYS.has(action)) return { allowed: true };
  if (!PRO_ONLY.has(action)) return { allowed: false, reason: 'unknown_action' };
  const tier = interactionTier(c, now, freeWindowDays);
  if (tier === 'pro' || tier === 'free_window') return { allowed: true, tier };
  return { allowed: false, reason: 'locked', upgrade: true };
}

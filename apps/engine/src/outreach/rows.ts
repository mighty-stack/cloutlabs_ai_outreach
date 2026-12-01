import type { Brand, Creator } from './core';

/** A creator row as Postgres returns it (numeric columns arrive as strings). */
export interface CreatorRow {
  id: string;
  site_id: string;
  external_id: string;
  name: string;
  niche: string | null;
  secondary_niches: string[];
  city: string | null;
  country: string | null;
  followers: number | null;
  engagement_rate: string | null;
  completed_gigs: number | null;
  min_rate: string | null;
  platforms: unknown;
  portfolio_url: string | null;
  profile_url: string | null;
  clout_score: number | null;
  tone: string;
  consent_at: Date | string | null;
  consent_version: string | null;
  agent_paused: boolean;
  free_window_ends_at: Date | string;
  plan: string;
  plan_expires_at: Date | string | null;
  deleted_at: Date | string | null;
  created_at: Date | string;
}

export function toCreator(r: CreatorRow, recentPlacements = 0): Creator {
  return {
    id: r.id,
    name: r.name,
    niche: r.niche,
    secondaryNiches: r.secondary_niches ?? [],
    city: r.city,
    country: r.country,
    followers: r.followers,
    engagementRate: r.engagement_rate === null ? null : Number(r.engagement_rate),
    completedGigs: r.completed_gigs,
    minRate: r.min_rate === null ? null : Number(r.min_rate),
    platforms: Array.isArray(r.platforms) ? (r.platforms as Creator['platforms']) : [],
    portfolioUrl: r.portfolio_url,
    profileUrl: r.profile_url,
    tone: r.tone,
    score: r.clout_score,
    createdAt: r.created_at,
    consentAt: r.consent_at,
    agentPaused: r.agent_paused,
    deletedAt: r.deleted_at,
    freeWindowEndsAt: r.free_window_ends_at,
    plan: r.plan,
    planExpiresAt: r.plan_expires_at,
    recentPlacements,
  };
}

export interface BrandRow {
  brand_id: string;
  name: string;
  category: string | null;
  niches_wanted: string[];
  city: string | null;
  country: string | null;
  website: string | null;
  budget_max: string | null;
  last_contacted_at: Date | string | null;
  contact_id: string;
  email: string;
  email_verified: boolean;
  bounced_at: Date | string | null;
  unsubscribed_at: Date | string | null;
}

export function toBrand(r: BrandRow): Brand {
  return {
    id: r.brand_id,
    name: r.name,
    category: r.category,
    nichesWanted: r.niches_wanted ?? [],
    city: r.city,
    country: r.country,
    website: r.website,
    budgetMax: r.budget_max === null ? null : Number(r.budget_max),
    contactEmail: r.email,
    emailVerified: r.email_verified,
    bouncedAt: r.bounced_at,
    unsubscribedAt: r.unsubscribed_at,
    lastContactedAt: r.last_contacted_at,
  };
}

/** Replies to pitch- or form-tagged addresses are routed back to the engine. */
export const replyAddress = (token: string, domain: string, kind: 'pitch' | 'form' = 'pitch'): string => `${kind}-${token}@${domain}`;
export const REPLY_LOCAL = /^(pitch|form)-([A-Za-z0-9_-]{8,64})$/;

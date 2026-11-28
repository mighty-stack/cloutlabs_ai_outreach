/** Plain data shapes used by the outreach core. No framework, database or network code in this folder. */

export interface Creator {
  id: string;
  name: string;
  niche?: string | null;
  secondaryNiches?: string[] | null;
  city?: string | null;
  country?: string | null;
  followers?: string | number | null;
  engagementRate?: string | number | null;
  completedGigs?: number | null;
  minRate?: number | null;
  platforms?: { name: string; handle?: string; followers?: number | string }[] | null;
  portfolioUrl?: string | null;
  profileUrl?: string | null;
  /** Writing tone the creator chose: friendly, professional or playful. */
  tone?: string | null;
  /** CloutLabs score, 0-100. */
  score?: number | null;
  createdAt?: string | Date;
  consentAt?: string | Date | null;
  agentPaused?: boolean;
  deletedAt?: string | Date | null;
  freeWindowEndsAt?: string | Date | null;
  plan?: 'free' | 'pro' | string | null;
  planExpiresAt?: string | Date | null;
  /** Placements in the last 30 days, used to rotate creators fairly. */
  recentPlacements?: number;
}

export interface Brand {
  id: string;
  name: string;
  category?: string | null;
  nichesWanted?: string[] | null;
  city?: string | null;
  country?: string | null;
  website?: string | null;
  budgetMax?: number | null;
  contactEmail?: string | null;
  emailVerified?: boolean | null;
  bouncedAt?: string | Date | null;
  unsubscribedAt?: string | Date | null;
  lastContactedAt?: string | Date | null;
}

export interface Draft {
  subject: string;
  body: string;
}

export type ReplyLabel = 'interested' | 'not_now' | 'question' | 'unsubscribe' | 'out_of_office' | 'other';

export interface Batch {
  brand: Brand;
  creators: Creator[];
  scores: number[];
  priority: number;
}

/** Defaults for the outreach agent. The engine reads overrides from environment variables (see config/config.ts). */
export const OUTREACH_DEFAULTS = Object.freeze({
  freeWindowDays: 7,
  maxCreatorsPerBrandEmail: 3,
  brandCooldownDays: 14,
  minMatchScore: 40,
  bounceRateLimit: 0.02,
  complaintRateLimit: 0.001,
  minSampleForRates: 50,
  manualReviewFirstN: 50,
  /** Warm-up: daily send cap by week since the first real send. */
  rampSchedule: Object.freeze([
    { week: 1, cap: 30 },
    { week: 2, cap: 100 },
    { week: 3, cap: 250 },
    { week: 4, cap: 250 },
    { week: 5, cap: 500 },
    { week: 6, cap: 500 },
    { week: 7, cap: 1000 },
  ]),
});

export interface RampStep { week: number; cap: number }

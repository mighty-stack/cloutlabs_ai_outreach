import { OUTREACH_DEFAULTS } from './config';
import type { RampStep } from './config';

const DAY = 86_400_000;

export interface RampStats { sent?: number; bounces?: number; complaints?: number }

/** Week number (1-based) since the first send date. */
export function rampWeek(startDate: string | Date, now: Date = new Date()): number {
  const days = Math.floor((new Date(now).getTime() - new Date(startDate).getTime()) / DAY);
  return Math.max(1, Math.floor(days / 7) + 1);
}

function capForWeek(week: number, schedule: readonly RampStep[]): number {
  let cap = schedule[0].cap;
  for (const s of schedule) if (week >= s.week) cap = s.cap;
  return cap;
}

/** The next lower cap in the schedule, or half if already at the lowest step. */
function stepDown(cap: number, schedule: readonly RampStep[]): number {
  const lower = schedule.map((s) => s.cap).filter((c) => c < cap);
  return lower.length ? Math.max(...lower) : Math.floor(cap / 2);
}

export interface DailyCapInput {
  startDate: string | Date;
  now?: Date;
  /** Rolling totals, for example the last 7 days. */
  stats?: RampStats;
  schedule?: readonly RampStep[];
  bounceRateLimit?: number;
  complaintRateLimit?: number;
  minSample?: number;
  killSwitch?: boolean;
}

export interface DailyCap { cap: number; week: number | null; reason: 'on_schedule' | 'throttled' | 'complaints_pause' | 'kill_switch' }

/**
 * Today's global send cap. Follows the warm-up schedule, steps down when the rolling bounce or
 * complaint rate is too high, pauses on a complaint spike, and is zero when the kill switch is on.
 */
export function dailyCap(input: DailyCapInput): DailyCap {
  const {
    startDate, now = new Date(), stats = {}, schedule = OUTREACH_DEFAULTS.rampSchedule,
    bounceRateLimit = OUTREACH_DEFAULTS.bounceRateLimit, complaintRateLimit = OUTREACH_DEFAULTS.complaintRateLimit,
    minSample = OUTREACH_DEFAULTS.minSampleForRates, killSwitch = false,
  } = input;
  if (killSwitch) return { cap: 0, week: null, reason: 'kill_switch' };
  const week = rampWeek(startDate, now);
  let cap = capForWeek(week, schedule);
  let reason: DailyCap['reason'] = 'on_schedule';

  const sent = stats.sent ?? 0;
  if (sent >= minSample) {
    const bounceRate = (stats.bounces ?? 0) / sent;
    const complaintRate = (stats.complaints ?? 0) / sent;
    if (complaintRate > complaintRateLimit * 3) return { cap: 0, week, reason: 'complaints_pause' };
    if (bounceRate > bounceRateLimit || complaintRate > complaintRateLimit) {
      cap = stepDown(cap, schedule);
      reason = 'throttled';
    }
  }
  return { cap, week, reason };
}

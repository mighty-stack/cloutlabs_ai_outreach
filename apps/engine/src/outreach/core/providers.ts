export interface ProviderState { name: string; dailyLimit: number; sentToday?: number; healthy?: boolean }

export interface Allocation { allocations: { provider: string; count: number }[]; total: number; unallocated: number }

/**
 * Spread today's sends across several email providers, round-robin, respecting each provider's
 * own daily limit and the global cap.
 */
export function allocate(input: { providers: ProviderState[]; globalCap: number; alreadySentToday?: number; requested: number }): Allocation {
  const { providers, globalCap, alreadySentToday = 0, requested } = input;
  const pool = providers
    .filter((p) => p.healthy !== false)
    .map((p) => ({ name: p.name, left: Math.max(0, p.dailyLimit - (p.sentToday ?? 0)), count: 0 }));

  const budget = Math.max(0, Math.min(globalCap - alreadySentToday, requested));
  let total = 0;
  let progressed = true;
  while (total < budget && progressed) {
    progressed = false;
    for (const p of pool) {
      if (total >= budget) break;
      if (p.left > 0) {
        p.left -= 1;
        p.count += 1;
        total += 1;
        progressed = true;
      }
    }
  }
  return {
    allocations: pool.filter((p) => p.count > 0).map((p) => ({ provider: p.name, count: p.count })),
    total,
    unallocated: Math.max(0, requested - total),
  };
}

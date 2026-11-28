import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { dailyCap, DailyCap, ProviderState } from './core';
import { OutreachProviders } from './providers.service';

export interface SiteSettings {
  site_id: string;
  kill_switch: boolean;
  manual_review_first_n: number;
  reviewed_count: number;
  ramp_start: string | null;
}

export interface TodayLimits extends DailyCap {
  sentToday: number;
  capLeft: number;
  providers: ProviderState[];
  settings: SiteSettings;
}

/** Today's send cap (warm-up ramp and health throttle) and each provider's room, in one place. */
@Injectable()
export class OutreachLimits {
  constructor(
    private readonly db: Db,
    private readonly providers: OutreachProviders,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async settings(siteId: string): Promise<SiteSettings | null> {
    const r = await this.db.asEngine((trx) =>
      sql<SiteSettings>`SELECT site_id, kill_switch, manual_review_first_n, reviewed_count, ramp_start::text AS ramp_start FROM ol_settings WHERE site_id = ${siteId}::uuid`.execute(trx),
    );
    return r.rows[0] ?? null;
  }

  /** Make sure today's row exists for every configured provider, with its current limit. */
  async ensureProviderRows(): Promise<void> {
    for (const p of this.providers.list) {
      await this.db.asEngine((trx) =>
        sql`INSERT INTO ol_provider_daily (provider, day, daily_limit) VALUES (${p.name}, current_date, ${p.dailyLimit}::int)
            ON CONFLICT (provider, day) DO UPDATE SET daily_limit = EXCLUDED.daily_limit`.execute(trx),
      );
    }
  }

  async today(siteId: string): Promise<TodayLimits | null> {
    const settings = await this.settings(siteId);
    if (!settings) return null;
    await this.ensureProviderRows();

    const week = await this.db.asEngine((trx) =>
      sql<{ sent: number; bounces: number; complaints: number }>`
        SELECT coalesce(sum(sent), 0)::int AS sent, coalesce(sum(bounces), 0)::int AS bounces, coalesce(sum(complaints), 0)::int AS complaints
          FROM ol_provider_daily WHERE day > current_date - 7`.execute(trx),
    );
    const todayRows = await this.db.asEngine((trx) =>
      sql<{ provider: string; daily_limit: number; sent: number; healthy: boolean }>`SELECT provider, daily_limit, sent, healthy FROM ol_provider_daily WHERE day = current_date`.execute(trx),
    );
    const configured = new Set(this.providers.list.map((p) => p.name));
    const providers: ProviderState[] = todayRows.rows
      .filter((r) => configured.has(r.provider))
      .map((r) => ({ name: r.provider, dailyLimit: r.daily_limit, sentToday: r.sent, healthy: r.healthy }));

    const cap = dailyCap({
      startDate: settings.ramp_start ?? new Date().toISOString().slice(0, 10),
      stats: week.rows[0],
      killSwitch: settings.kill_switch,
    });
    const sentToday = providers.reduce((t, p) => t + (p.sentToday ?? 0), 0);
    return { ...cap, sentToday, capLeft: Math.max(0, cap.cap - sentToday), providers, settings };
  }

  async enabledSites(): Promise<string[]> {
    if (!this.config.OUTREACH_ENABLED) return [];
    const r = await this.db.asEngine((trx) => sql<{ site_id: string }>`SELECT site_id FROM ol_settings WHERE NOT kill_switch`.execute(trx));
    return r.rows.map((x) => x.site_id);
  }
}

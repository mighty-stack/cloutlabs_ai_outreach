import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { randomToken } from '../common/crypto';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { buildBatches } from './core';
import { OutreachLimits } from './limits.service';
import { BrandRow, CreatorRow, toBrand, toCreator } from './rows';

const MAX_NEW_PER_RUN = 200;
const BRAND_POOL = 3000;

/**
 * Every few minutes: pair brands with creators (one batch = one brand and up to 3 creators) and
 * leave each batch as a "draft" for the drafter. It plans only as many as today's cap can send,
 * so the queue never grows faster than the warm-up ramp allows.
 */
@Injectable()
export class OutreachPlanner {
  private readonly logger = new Logger('OutreachPlanner');

  constructor(
    private readonly db: Db,
    private readonly limits: OutreachLimits,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async planAll(): Promise<Record<string, number> | { disabled: true }> {
    if (!this.config.OUTREACH_ENABLED) return { disabled: true };
    const out: Record<string, number> = {};
    for (const siteId of await this.limits.enabledSites()) out[siteId] = await this.planSite(siteId);
    return out;
  }

  async planSite(siteId: string): Promise<number> {
    const today = await this.limits.today(siteId);
    if (!today || today.capLeft <= 0) return 0;

    const open = await this.db.asEngine((trx) =>
      sql<{ n: number }>`SELECT count(*)::int AS n FROM ol_batches WHERE site_id = ${siteId}::uuid AND status IN ('draft', 'needs_review', 'approved')`.execute(trx),
    );
    const room = Math.min(MAX_NEW_PER_RUN, today.capLeft - open.rows[0].n);
    if (room <= 0) return 0;

    const creatorRows = await this.db.asEngine((trx) =>
      sql<CreatorRow & { recent: number }>`
        SELECT c.*, (SELECT count(*) FROM ol_batch_creators bc JOIN ol_batches b ON b.id = bc.batch_id
                      WHERE bc.creator_id = c.id AND b.created_at > now() - interval '30 days')::int AS recent
          FROM ol_creators c
         WHERE c.site_id = ${siteId}::uuid AND c.consent_at IS NOT NULL AND NOT c.agent_paused AND c.deleted_at IS NULL`.execute(trx),
    );
    if (!creatorRows.rows.length) return 0;

    const brandRows = await this.db.asEngine((trx) =>
      sql<BrandRow>`
        SELECT b.id AS brand_id, b.name, b.category, b.niches_wanted, b.city, b.country, b.website, b.budget_max, b.last_contacted_at,
               c.id AS contact_id, c.email::text AS email, c.email_verified, c.bounced_at, c.unsubscribed_at
          FROM ol_brands b
          JOIN LATERAL (SELECT * FROM ol_contacts k
                         WHERE k.brand_id = b.id AND k.email_verified AND k.bounced_at IS NULL AND k.unsubscribed_at IS NULL
                         ORDER BY k.created_at LIMIT 1) c ON true
         WHERE b.site_id = ${siteId}::uuid
           AND (b.last_contacted_at IS NULL OR b.last_contacted_at < now() - make_interval(days => ${this.config.OUTREACH_BRAND_COOLDOWN_DAYS}::int))
           AND NOT EXISTS (SELECT 1 FROM ol_batches x WHERE x.brand_id = b.id AND x.status IN ('draft', 'needs_review', 'approved', 'sending', 'held'))
           AND NOT EXISTS (SELECT 1 FROM email_suppressions s WHERE s.address = c.email)
         ORDER BY b.last_contacted_at NULLS FIRST, b.created_at
         LIMIT ${BRAND_POOL}`.execute(trx),
    );
    if (!brandRows.rows.length) return 0;

    const contactByBrand = new Map(brandRows.rows.map((r) => [r.brand_id, r.contact_id]));
    const batches = buildBatches({
      brands: brandRows.rows.map(toBrand),
      creators: creatorRows.rows.map((r) => toCreator(r, r.recent)),
      limit: room,
      perBrand: this.config.OUTREACH_MAX_CREATORS_PER_EMAIL,
      cooldownDays: this.config.OUTREACH_BRAND_COOLDOWN_DAYS,
      minScore: this.config.OUTREACH_MIN_MATCH,
    });

    let created = 0;
    for (const b of batches) {
      await this.db.asEngine(async (trx) => {
        const row = await sql<{ id: string }>`
          INSERT INTO ol_batches (site_id, brand_id, contact_id, reply_token)
          VALUES (${siteId}::uuid, ${b.brand.id}::uuid, ${contactByBrand.get(b.brand.id)!}::uuid, ${randomToken(12)})
          RETURNING id`.execute(trx);
        const batchId = row.rows[0].id;
        for (let i = 0; i < b.creators.length; i++) {
          await sql`INSERT INTO ol_batch_creators (batch_id, creator_id, site_id, match_score) VALUES (${batchId}::uuid, ${b.creators[i].id}::uuid, ${siteId}::uuid, ${b.scores[i]}::int)`.execute(trx);
        }
      });
      created++;
    }
    if (created) this.logger.log(`Planned ${created} outreach batches for site ${siteId}`);
    return created;
  }
}

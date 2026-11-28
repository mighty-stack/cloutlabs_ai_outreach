import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AiBadOutput, AiBudgetExhausted, AiRateLimited, AiService } from '../ai/ai.service';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { buildPitchPrompt, composeEmail, unsubscribeUrl, validateDraft } from './core';
import { OutreachLimits } from './limits.service';
import { BrandRow, CreatorRow, toBrand, toCreator } from './rows';

export const PitchDraft = z.object({ subject: z.string().min(3).max(120), body: z.string().min(20).max(1800) });
const MAX_DRAFT_ATTEMPTS = 2;

/**
 * Writes each planned batch's email with the AI (one short call per brand), checks it against the
 * creators' real facts in code, adds the disclosure and unsubscribe footer in code, and either sends
 * it to review (the first emails) or approves it for sending.
 */
@Injectable()
export class OutreachDrafter {
  private readonly logger = new Logger('OutreachDrafter');

  constructor(
    private readonly db: Db,
    private readonly ai: AiService,
    private readonly limits: OutreachLimits,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async draftDue(limit = 10): Promise<Record<string, number> | { disabled: true }> {
    if (!this.config.OUTREACH_ENABLED) return { disabled: true };
    if (!this.ai.enabled) return { waiting_for_ai: 1 };
    const tally: Record<string, number> = {};
    const due = await this.db.asEngine((trx) =>
      sql<{ id: string; site_id: string }>`
        SELECT b.id, b.site_id FROM ol_batches b JOIN ol_settings s ON s.site_id = b.site_id
         WHERE b.status = 'draft' AND NOT s.kill_switch ORDER BY b.created_at LIMIT ${limit}::int`.execute(trx),
    );
    for (const { id, site_id } of due.rows) {
      const out = await this.draftOne(id, site_id);
      tally[out] = (tally[out] ?? 0) + 1;
      if (out === 'waiting') break; // AI budget or per-minute limit: try again on the next run
    }
    return tally;
  }

  async draftOne(batchId: string, siteId: string): Promise<'approved' | 'needs_review' | 'retry' | 'held' | 'waiting' | 'skipped'> {
    const batch = await this.db.asEngine((trx) =>
      sql<BrandRow & { batch_id: string; draft_attempts: number; reply_token: string }>`
        SELECT b.id AS batch_id, b.draft_attempts, b.reply_token,
               br.id AS brand_id, br.name, br.category, br.niches_wanted, br.city, br.country, br.website, br.budget_max, br.last_contacted_at,
               c.id AS contact_id, c.email::text AS email, c.email_verified, c.bounced_at, c.unsubscribed_at
          FROM ol_batches b JOIN ol_brands br ON br.id = b.brand_id JOIN ol_contacts c ON c.id = b.contact_id
         WHERE b.id = ${batchId}::uuid AND b.status = 'draft'`.execute(trx),
    );
    const row = batch.rows[0];
    if (!row) return 'skipped';

    const creatorRows = await this.db.asEngine((trx) =>
      sql<CreatorRow>`
        SELECT c.* FROM ol_batch_creators bc JOIN ol_creators c ON c.id = bc.creator_id
         WHERE bc.batch_id = ${batchId}::uuid ORDER BY bc.match_score DESC`.execute(trx),
    );
    const creators = creatorRows.rows.map((r) => toCreator(r));
    // Someone paused, withdrew consent or deleted themselves since planning: hold the batch.
    if (creators.length === 0 || creatorRows.rows.some((r) => !r.consent_at || r.agent_paused || r.deleted_at)) {
      await this.setStatus(batchId, 'held', 'creator_inactive');
      return 'held';
    }
    const brand = toBrand(row);

    let draft: z.infer<typeof PitchDraft>;
    try {
      const prompt = buildPitchPrompt({ brand, creators });
      draft = (await this.ai.run({ task: 'app_paragraph', ...prompt, schema: PitchDraft, maxOutputTokens: 450, subject: { type: 'ol_batch', id: batchId } })).data;
    } catch (e) {
      if (e instanceof AiBudgetExhausted || e instanceof AiRateLimited) return 'waiting';
      if (e instanceof AiBadOutput) return this.failAttempt(batchId, row.draft_attempts, ['ai_output_unusable']);
      throw e;
    }

    const check = validateDraft({ draft, creators, brand });
    if (!check.ok) return this.failAttempt(batchId, row.draft_attempts, check.problems);

    const secret = this.config.UNSUBSCRIBE_SECRET;
    if (!secret) throw new Error('UNSUBSCRIBE_SECRET is not set');
    const email = composeEmail({
      draft, creators, orgName: this.config.OUTREACH_FROM_NAME, mailingAddress: this.config.OUTREACH_MAILING_ADDRESS || undefined,
      unsubscribeUrl: unsubscribeUrl(this.config.OUTREACH_PUBLIC_URL, row.email, secret),
    });

    const s = await this.limits.settings(siteId);
    const needsReview = !s || s.reviewed_count < s.manual_review_first_n;
    await this.db.asEngine((trx) =>
      sql`UPDATE ol_batches
             SET subject = ${email.subject}, body = ${email.text}, validation_problems = '{}',
                 status = ${needsReview ? 'needs_review' : 'approved'},
                 scheduled_for = ${needsReview ? null : sql`now() + (random() * interval '20 minutes')`}
           WHERE id = ${batchId}::uuid AND status = 'draft'`.execute(trx),
    );
    return needsReview ? 'needs_review' : 'approved';
  }

  private async failAttempt(batchId: string, attempts: number, problems: string[]): Promise<'retry' | 'held'> {
    const next = attempts + 1;
    const hold = next >= MAX_DRAFT_ATTEMPTS;
    this.logger.log(`batch ${batchId}: draft rejected (${problems.join('; ')})${hold ? ', held for a person' : ', will retry'}`);
    await this.db.asEngine((trx) =>
      sql`UPDATE ol_batches SET draft_attempts = ${next}::smallint, validation_problems = ${problems}::text[],
                 status = ${hold ? 'held' : 'draft'}, error = ${hold ? 'draft_failed_checks' : null}
           WHERE id = ${batchId}::uuid`.execute(trx),
    );
    return hold ? 'held' : 'retry';
  }

  private setStatus(batchId: string, status: 'held', error: string) {
    return this.db.asEngine((trx) => sql`UPDATE ol_batches SET status = ${status}, error = ${error} WHERE id = ${batchId}::uuid`.execute(trx));
  }
}

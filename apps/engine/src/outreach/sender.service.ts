import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { allocate, preSendCheck, unsubscribeUrl } from './core';
import { OutreachEvents } from './events.service';
import { OutreachLimits } from './limits.service';
import { OutreachProviders } from './providers.service';
import { replyAddress } from './rows';

const MAX_SEND_ATTEMPTS = 3;
export type SendOutcome = 'sent' | 'held' | 'rescheduled' | 'failed' | 'skipped';

interface BatchForSend {
  id: string;
  site_id: string;
  subject: string | null;
  body: string | null;
  reply_token: string;
  brand_id: string;
  brand_category: string | null;
  brand_city: string | null;
  email: string;
  bounced_at: Date | null;
  unsubscribed_at: Date | null;
  kill_switch: boolean;
  send_attempts: number;
  inactive_creators: number;
}

/**
 * Sends approved batches, a few each minute. Every send is checked again at the last moment
 * (kill switch, suppression, creators still active), counted against today's warm-up cap and the
 * chosen provider's own daily limit, and spread across the providers round-robin.
 */
@Injectable()
export class OutreachSender {
  private readonly logger = new Logger('OutreachSender');

  constructor(
    private readonly db: Db,
    private readonly limits: OutreachLimits,
    private readonly providers: OutreachProviders,
    private readonly events: OutreachEvents,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async sendDue(perRun = 3): Promise<Record<string, number> | { disabled: true }> {
    if (!this.config.OUTREACH_ENABLED) return { disabled: true };
    const tally: Record<string, number> = {};
    for (const siteId of await this.limits.enabledSites()) {
      const today = await this.limits.today(siteId);
      if (!today || today.capLeft <= 0) continue;
      const plan = allocate({ providers: today.providers, globalCap: today.cap, alreadySentToday: today.sentToday, requested: perRun });
      const slots = plan.allocations.flatMap((a) => Array.from({ length: a.count }, () => a.provider));
      if (!slots.length) continue;

      const due = await this.db.asEngine((trx) =>
        sql<{ id: string }>`SELECT id FROM ol_batches WHERE site_id = ${siteId}::uuid AND status = 'approved' AND scheduled_for <= now()
                             ORDER BY scheduled_for LIMIT ${slots.length}::int`.execute(trx),
      );
      for (let i = 0; i < due.rows.length; i++) {
        const out = await this.sendOne(due.rows[i].id, slots[i]);
        tally[out] = (tally[out] ?? 0) + 1;
      }
    }
    return tally;
  }

  async sendOne(batchId: string, providerName: string): Promise<SendOutcome> {
    const provider = this.providers.get(providerName);
    if (!provider) return 'skipped';

    // Take the batch. Anyone else who tries now gets nothing.
    const claimed = await this.db.asEngine((trx) =>
      sql`UPDATE ol_batches SET status = 'sending', send_attempts = send_attempts + 1 WHERE id = ${batchId}::uuid AND status = 'approved' RETURNING id`.execute(trx),
    );
    if (!claimed.rows.length) return 'skipped';

    const b = await this.load(batchId);
    if (!b || !b.subject || !b.body) {
      await this.finish(batchId, 'held', 'missing_content');
      return 'held';
    }

    // Last-moment checks.
    const suppressedRow = await this.db.asEngine((trx) => sql`SELECT 1 FROM email_suppressions WHERE address = ${b.email}`.execute(trx));
    const suppressed = new Set<string>(suppressedRow.rows.length || b.unsubscribed_at ? [b.email.toLowerCase()] : []);
    const gate = preSendCheck({
      email: b.email, suppressed, killSwitch: b.kill_switch, capLeft: 1, bounced: !!b.bounced_at, manualReviewFirstN: 0, approved: true,
    });
    if (!gate.send) {
      if (gate.hold === 'kill_switch') return this.backToApproved(batchId, 'kill_switch');
      await this.finish(batchId, 'held', gate.hold);
      return 'held';
    }
    if (b.inactive_creators > 0) {
      await this.finish(batchId, 'held', 'creator_inactive');
      return 'held';
    }

    // Count it against the provider's own daily limit first.
    const counted = await this.db.asEngine((trx) =>
      sql`UPDATE ol_provider_daily SET sent = sent + 1 WHERE provider = ${providerName} AND day = current_date AND sent < daily_limit AND healthy RETURNING sent`.execute(trx),
    );
    if (!counted.rows.length) return this.backToApproved(batchId, 'provider_limit');

    const secret = this.config.UNSUBSCRIBE_SECRET!;
    const unsub = unsubscribeUrl(this.config.OUTREACH_PUBLIC_URL, b.email, secret);
    try {
      const messageId = await provider.send({
        from: { name: this.config.OUTREACH_FROM_NAME, address: this.config.OUTREACH_FROM_ADDRESS },
        to: b.email,
        replyTo: replyAddress(b.reply_token, this.config.OUTREACH_REPLY_DOMAIN),
        subject: b.subject,
        text: b.body,
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
      await this.db.asEngine(async (trx) => {
        await sql`UPDATE ol_batches SET status = 'sent', sent_at = now(), provider = ${providerName}, provider_message_id = ${messageId ?? null}, error = NULL WHERE id = ${batchId}::uuid`.execute(trx);
        await sql`UPDATE ol_brands SET last_contacted_at = now() WHERE id = ${b.brand_id}::uuid`.execute(trx);
        await sql`UPDATE ol_settings SET ramp_start = coalesce(ramp_start, current_date) WHERE site_id = ${b.site_id}::uuid`.execute(trx);
      });
      await this.announceSent(b);
      return 'sent';
    } catch (e) {
      // Give the count back, then retry later or give up.
      await this.db.asEngine((trx) => sql`UPDATE ol_provider_daily SET sent = greatest(sent - 1, 0) WHERE provider = ${providerName} AND day = current_date`.execute(trx));
      const msg = (e as Error).message.slice(0, 300);
      this.logger.warn(`batch ${batchId} via ${providerName}: ${msg}`);
      if (b.send_attempts >= MAX_SEND_ATTEMPTS) {
        await this.finish(batchId, 'failed', `send_error: ${msg}`);
        return 'failed';
      }
      await this.db.asEngine((trx) =>
        sql`UPDATE ol_batches SET status = 'approved', scheduled_for = now() + interval '30 minutes', error = ${msg} WHERE id = ${batchId}::uuid`.execute(trx),
      );
      return 'rescheduled';
    }
  }

  private async announceSent(b: BatchForSend) {
    const creators = await this.db.asEngine((trx) =>
      sql<{ external_id: string }>`SELECT c.external_id FROM ol_batch_creators bc JOIN ol_creators c ON c.id = bc.creator_id WHERE bc.batch_id = ${b.id}::uuid`.execute(trx),
    );
    for (const c of creators.rows) {
      await this.events.emit(b.site_id, 'outreach.batch_sent', c.external_id, `${b.id}:${c.external_id}`, {
        batch_id: b.id, brand_category: b.brand_category, brand_city: b.brand_city,
      });
    }
  }

  private async load(batchId: string): Promise<BatchForSend | undefined> {
    const r = await this.db.asEngine((trx) =>
      sql<BatchForSend>`
        SELECT b.id, b.site_id, b.subject, b.body, b.reply_token, b.send_attempts, br.id AS brand_id, br.category AS brand_category, br.city AS brand_city,
               c.email::text AS email, c.bounced_at, c.unsubscribed_at, s.kill_switch,
               (SELECT count(*)::int FROM ol_batch_creators bc JOIN ol_creators cr ON cr.id = bc.creator_id
                 WHERE bc.batch_id = b.id AND (cr.consent_at IS NULL OR cr.agent_paused OR cr.deleted_at IS NOT NULL)) AS inactive_creators
          FROM ol_batches b JOIN ol_brands br ON br.id = b.brand_id JOIN ol_contacts c ON c.id = b.contact_id JOIN ol_settings s ON s.site_id = b.site_id
         WHERE b.id = ${batchId}::uuid`.execute(trx),
    );
    return r.rows[0];
  }

  private finish(batchId: string, status: 'held' | 'failed', error: string) {
    return this.db.asEngine((trx) => sql`UPDATE ol_batches SET status = ${status}, error = ${error} WHERE id = ${batchId}::uuid`.execute(trx));
  }

  private async backToApproved(batchId: string, why: string): Promise<SendOutcome> {
    // Not this batch's fault (kill switch on, or this provider is full): put it back without using up an attempt.
    await this.db.asEngine((trx) =>
      sql`UPDATE ol_batches SET status = 'approved', send_attempts = greatest(send_attempts - 1, 0), error = ${why} WHERE id = ${batchId}::uuid`.execute(trx),
    );
    return 'rescheduled';
  }
}

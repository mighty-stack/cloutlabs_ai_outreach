import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AiBadOutput, AiBudgetExhausted, AiRateLimited, AiService } from '../ai/ai.service';
import { withoutQuotes } from '../common/email-text';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { MailService } from '../messaging/mail.service';
import { QUEUES, QueueService } from '../queues/queue.service';
import { RedisService } from '../redis/redis.service';
import { buildClassifyPrompt, ReplyLabel, sortOutreachReply } from './core';
import { OutreachEvents } from './events.service';
import { replyAddress, REPLY_LOCAL } from './rows';

export interface InboundMail {
  to: string;
  from: string;
  subject?: string;
  message_id?: string;
  in_reply_to?: string;
  raw_key: string;
  text?: string;
}

export const ReplyClass = z.object({
  label: z.enum(['interested', 'not_now', 'question', 'unsubscribe', 'out_of_office', 'other']),
  confidence: z.number().min(0).max(1),
  summary: z.string().max(300),
});

interface SesDeliveryEvent {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: string };
  bounce?: { bounceType?: string; bouncedRecipients?: { emailAddress?: string }[] };
  complaint?: { complainedRecipients?: { emailAddress?: string }[] };
}

/** Replies from brands (to pitch-<token>@reply domain), unsubscribes, and bounce/complaint notices. */
@Injectable()
export class OutreachInbound {
  private readonly logger = new Logger('OutreachInbound');

  constructor(
    private readonly db: Db,
    private readonly ai: AiService,
    private readonly mail: MailService,
    private readonly queues: QueueService,
    private readonly redis: RedisService,
    private readonly events: OutreachEvents,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Is this inbound address one of ours? The shared email hook asks before handing the message over. */
  owns(to: string): boolean {
    const [local, domain] = to.toLowerCase().trim().split('@');
    return !!local && REPLY_LOCAL.test(local) && domain === this.config.OUTREACH_REPLY_DOMAIN.toLowerCase();
  }

  async receive(m: InboundMail): Promise<{ stored: boolean }> {
    const local = m.to.toLowerCase().trim().split('@')[0];
    const match = REPLY_LOCAL.exec(local);
    if (!match) return { stored: false };
    const [, kind, token] = match;
    if (kind === 'form') {
      const form = await this.db.asEngine((trx) =>
        sql<{ id: string; site_id: string }>`
          SELECT id, site_id FROM ol_form_submissions
           WHERE reply_token = ${token} AND status IN ('submitting', 'submitted')`.execute(trx),
      );
      const submission = form.rows[0];
      if (!submission) {
        this.logger.warn('Reply to an unknown contact-form address');
        return { stored: false };
      }
      await this.db.asEngine((trx) =>
        sql`
          INSERT INTO ol_form_replies (site_id, submission_id, from_addr, subject, raw_key, text_excerpt, provider_message_id)
          VALUES (${submission.site_id}::uuid, ${submission.id}::uuid, ${m.from}, ${m.subject?.slice(0, 500) ?? null},
                  ${m.raw_key}, ${m.text ? withoutQuotes(m.text).slice(0, 4000) : null}, ${m.message_id ?? null})
          ON CONFLICT (provider_message_id) WHERE provider_message_id IS NOT NULL DO NOTHING`.execute(trx),
      );
      return { stored: true };
    }
    const batch = await this.db.asEngine((trx) => sql<{ id: string; site_id: string }>`SELECT id, site_id FROM ol_batches WHERE reply_token = ${token}`.execute(trx));
    const b = batch.rows[0];
    if (!b) {
      this.logger.warn('Reply to an unknown outreach address');
      return { stored: false };
    }
    const messageId = m.message_id ?? null;
    const row = await this.db.asEngine((trx) =>
      sql<{ id: string }>`
        INSERT INTO ol_replies (site_id, batch_id, from_addr, subject, raw_key, text_excerpt, provider_message_id)
        VALUES (${b.site_id}::uuid, ${b.id}::uuid, ${m.from}, ${m.subject?.slice(0, 500) ?? null}, ${m.raw_key},
                ${m.text ? withoutQuotes(m.text).slice(0, 4000) : null}, ${messageId})
        ON CONFLICT (provider_message_id) WHERE provider_message_id IS NOT NULL DO NOTHING
        RETURNING id`.execute(trx),
    );
    if (!row.rows.length) return { stored: true }; // already had it
    await this.queues.add(QUEUES.ai, 'outreach_reply_sort', { replyId: row.rows[0].id }, { jobId: `outreach_reply_sort-${row.rows[0].id}`, attempts: 3 });
    return { stored: true };
  }

  /** Worker: label the reply (rules first, AI if unclear), then act on it. */
  async sort(replyId: string): Promise<ReplyLabel | 'skipped'> {
    const r = await this.db.asEngine((trx) =>
      sql<{ id: string; site_id: string; batch_id: string; subject: string | null; text_excerpt: string | null; label: string | null;
            contact_email: string; contact_id: string; brand_category: string | null; batch_subject: string | null; reply_token: string }>`
        SELECT r.id, r.site_id, r.batch_id, r.subject, r.text_excerpt, r.label, c.email::text AS contact_email, c.id AS contact_id,
               br.category AS brand_category, b.subject AS batch_subject, b.reply_token
          FROM ol_replies r JOIN ol_batches b ON b.id = r.batch_id JOIN ol_contacts c ON c.id = b.contact_id JOIN ol_brands br ON br.id = b.brand_id
         WHERE r.id = ${replyId}::uuid`.execute(trx),
    );
    const reply = r.rows[0];
    if (!reply || reply.label) return 'skipped';

    const subject = reply.subject ?? '';
    const text = reply.text_excerpt ?? '';
    let label: ReplyLabel = sortOutreachReply(subject, text) ?? 'other';
    let confidence = label === 'other' ? 0 : 0.9;
    let summary: string | null = null;
    let handledBy = 'rules';
    if (label === 'other' && this.ai.enabled && text.length > 20) {
      try {
        const out = await this.ai.run({ task: 'reply_sort', ...buildClassifyPrompt(text), schema: ReplyClass, maxOutputTokens: 150, subject: { type: 'ol_reply', id: replyId } });
        label = out.data.label;
        confidence = out.data.confidence;
        summary = out.data.summary;
        handledBy = 'ai';
      } catch (e) {
        // No budget or an unusable answer: leave it as "other" for a person to read. Never lose an opt-out this way: rules ran first.
        if (!(e instanceof AiBudgetExhausted || e instanceof AiRateLimited || e instanceof AiBadOutput)) throw e;
      }
    }
    await this.db.asEngine((trx) =>
      sql`UPDATE ol_replies SET label = ${label}, confidence = ${confidence}::real, summary = ${summary}, handled_by = ${handledBy} WHERE id = ${replyId}::uuid`.execute(trx),
    );

    if (label === 'unsubscribe') await this.unsubscribe(reply.contact_email, 'unsubscribe');
    if (label === 'interested' || label === 'question') await this.createLeads(reply.site_id, reply.batch_id, replyId, label, reply.brand_category);
    if (label === 'interested') await this.holdingReply(reply.batch_id, reply.contact_email, reply.reply_token, reply.batch_subject);
    return label;
  }

  private async createLeads(siteId: string, batchId: string, replyId: string, label: string, category: string | null) {
    const created = await this.db.asEngine((trx) =>
      sql<{ id: string; external_id: string }>`
        INSERT INTO ol_leads (site_id, creator_id, batch_id, reply_id)
        SELECT ${siteId}::uuid, bc.creator_id, ${batchId}::uuid, ${replyId}::uuid
          FROM ol_batch_creators bc JOIN ol_creators c ON c.id = bc.creator_id
         WHERE bc.batch_id = ${batchId}::uuid AND c.deleted_at IS NULL
        ON CONFLICT (creator_id, batch_id) DO NOTHING
        RETURNING id, (SELECT external_id FROM ol_creators WHERE id = ol_leads.creator_id) AS external_id`.execute(trx),
    );
    for (const lead of created.rows) {
      await this.events.emit(siteId, 'outreach.lead_created', lead.external_id, lead.id, { lead_id: lead.id, interest: label, brand_category: category });
    }
  }

  /** One short "we'll connect you" reply per batch, so an interested brand is never left waiting in silence. */
  private async holdingReply(batchId: string, to: string, token: string, subject: string | null) {
    if (!this.config.OUTREACH_HOLDING_REPLIES) return;
    const first = await this.redis.client.set(`ol-holding:${batchId}`, '1', 'EX', 30 * 86400, 'NX');
    if (!first) return;
    try {
      await this.mail.send({
        to,
        from: `${this.config.OUTREACH_FROM_NAME} <${this.config.OUTREACH_FROM_ADDRESS}>`,
        replyTo: replyAddress(token, this.config.OUTREACH_REPLY_DOMAIN),
        subject: `Re: ${subject ?? 'Creator introduction'}`.slice(0, 200),
        text: [
          'Thank you for getting back to us. We are connecting you with the creators now and will be in touch shortly.',
          'If none of them is quite right, reply with what you are looking for (type of content, budget, timing) and we will suggest others.',
          '',
          `${this.config.OUTREACH_FROM_NAME}`,
        ].join('\n'),
      });
    } catch (e) {
      this.logger.warn(`Holding reply not sent: ${(e as Error).message}`);
      await this.redis.client.del(`ol-holding:${batchId}`);
    }
  }

  /** Stop all mail to an address: suppression list, contact flag, and any unsent batches. */
  async unsubscribe(email: string, reason: 'unsubscribe' | 'complaint' | 'bounce' | 'manual'): Promise<void> {
    const address = email.trim().toLowerCase();
    await this.db.asEngine(async (trx) => {
      await sql`INSERT INTO email_suppressions (address, reason) VALUES (${address}, ${reason}) ON CONFLICT DO NOTHING`.execute(trx);
      await sql`UPDATE ol_contacts SET unsubscribed_at = coalesce(unsubscribed_at, now()) WHERE email = ${address}`.execute(trx);
      await sql`UPDATE ol_batches SET status = 'held', error = 'recipient_suppressed'
                 WHERE contact_id IN (SELECT id FROM ol_contacts WHERE email = ${address}) AND status IN ('draft', 'needs_review', 'approved')`.execute(trx);
    });
  }

  /** Process permanent SES bounces and complaints through the same suppression path as other providers. */
  async sesEvent(event: unknown): Promise<string> {
    if (!event || typeof event !== 'object') return 'ignored';
    const notice = event as SesDeliveryEvent;
    const type = notice.eventType ?? notice.notificationType;
    const messageId = notice.mail?.messageId;
    const addresses: string[] =
      type === 'Bounce' && notice.bounce?.bounceType === 'Permanent'
        ? (notice.bounce.bouncedRecipients ?? []).flatMap((recipient) => recipient.emailAddress ? [recipient.emailAddress] : [])
        : type === 'Complaint'
          ? (notice.complaint?.complainedRecipients ?? []).flatMap((recipient) => recipient.emailAddress ? [recipient.emailAddress] : [])
          : [];
    if (!addresses.length) return 'ignored';

    const deliveryType = type === 'Bounce' ? 'bounce' : 'complaint';
    for (const address of addresses) {
      await this.onDeliveryEvent({ type: deliveryType, address, messageId, provider: 'ses' });
    }
    return deliveryType;
  }

  /** A bounce or complaint from any provider. Both stop all future mail to the address and feed the ramp's throttle. */
  async onDeliveryEvent(e: { type: 'bounce' | 'complaint'; address: string; messageId?: string; provider?: string }): Promise<'ignored' | 'bounce' | 'complaint'> {
    const address = e.address.trim().toLowerCase();
    if (!address) return 'ignored';
    await this.db.asEngine(async (trx) => {
      await sql`INSERT INTO email_suppressions (address, reason) VALUES (${address}, ${e.type}) ON CONFLICT DO NOTHING`.execute(trx);
      await sql`UPDATE ol_contacts SET bounced_at = coalesce(bounced_at, now()) WHERE email = ${address} AND ${e.type}::text = 'bounce'`.execute(trx);
      await sql`UPDATE ol_contacts SET unsubscribed_at = coalesce(unsubscribed_at, now()) WHERE email = ${address} AND ${e.type}::text = 'complaint'`.execute(trx);

      // Count it against the provider that sent it, on the day it was sent.
      const sent = e.messageId
        ? await sql<{ provider: string | null; day: string }>`SELECT provider, (sent_at AT TIME ZONE 'UTC')::date::text AS day FROM ol_batches WHERE provider_message_id = ${e.messageId}`.execute(trx)
        : { rows: [] as { provider: string | null; day: string }[] };
      const hit = sent.rows[0];
      const provider = hit?.provider ?? e.provider ?? null;
      if (provider) {
        const col = e.type === 'bounce' ? sql`bounces` : sql`complaints`;
        await sql`UPDATE ol_provider_daily SET ${col} = ${col} + 1 WHERE provider = ${provider} AND day = ${hit?.day ?? null}::date`.execute(trx)
          .then(async (r) => {
            if (!Number(r.numAffectedRows ?? 0)) await sql`UPDATE ol_provider_daily SET ${col} = ${col} + 1 WHERE provider = ${provider} AND day = current_date`.execute(trx);
          });
      }
      if (e.type === 'bounce' && e.messageId) {
        await sql`UPDATE ol_batches SET status = 'bounced' WHERE provider_message_id = ${e.messageId} AND status = 'sent'`.execute(trx);
      }
    });
    return e.type;
  }
}

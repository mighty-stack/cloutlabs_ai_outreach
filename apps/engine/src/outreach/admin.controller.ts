import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { Actor, Auth, CurrentActor, requireRole } from '../auth/actor';
import { Problem } from '../common/problem';
import { Uuid, ZodPipe } from '../common/zod';
import { Db } from '../db/db.service';
import { OutreachBrands } from './brands.service';
import { OutreachDiscovery } from './discovery.service';
import { OutreachEvents } from './events.service';
import { OutreachForms } from './forms.service';
import { agentState, interactionTier } from './core';
import { OutreachLimits } from './limits.service';
import { BrandsInput } from './outreach.controller';
import { CreatorRow, toCreator } from './rows';

const QueueQuery = z.object({ status: z.enum(['needs_review', 'held', 'failed', 'bounced']).default('needs_review') }).strict();
const ApproveInput = z.object({ subject: z.string().trim().min(3).max(120).optional(), body: z.string().trim().min(20).max(4000).optional() }).strict();
const SettingsInput = z.object({ kill_switch: z.boolean().optional(), manual_review_first_n: z.number().int().min(0).max(100000).optional() }).strict();
const RepliesQuery = z.object({ label: z.enum(['interested', 'not_now', 'question', 'unsubscribe', 'out_of_office', 'other']).default('other') }).strict();
const DiscoveryInput = z.object({ query: z.string().trim().min(3).max(160), limit: z.number().int().min(1).max(50).default(20) }).strict();
const FormStatusQuery = z.object({ status: z.enum(['needs_review', 'approved', 'needs_staff', 'submitted', 'blocked']).default('needs_review') }).strict();
const FormApprovalInput = z.object({ permission_confirmed: z.literal(true) }).strict();
const FormSubmissionInput = z.object({
  creator_external_ids: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
  message: z.string().trim().min(20).max(2000),
}).strict();

const STAFF = ['admin', 'moderator'];

/**
 * Staff tools for the outreach agent: the review queue (the first emails are read by a person),
 * the kill switch, replies the AI could not sort, and today's numbers. Staff sign in on the
 * CloutLabs site (set OUTREACH_SITE_SLUG=cloutlabs), and everything is limited to that site.
 */
@Controller('admin/outreach')
export class OutreachAdminController {
  constructor(
    private readonly db: Db,
    private readonly limits: OutreachLimits,
    private readonly events: OutreachEvents,
    private readonly brands: OutreachBrands,
    private readonly discovery: OutreachDiscovery,
    private readonly forms: OutreachForms,
  ) {}

  @Auth('staff') @Get('queue')
  async queue(@CurrentActor() a: Actor, @Query(new ZodPipe(QueueQuery)) q: z.infer<typeof QueueQuery>) {
    requireRole(a, STAFF);
    const r = await this.db.forSite(a.siteId!, (trx) =>
      sql`SELECT b.id, b.status, b.subject, b.body, b.validation_problems, b.error, b.created_at, br.name AS brand_name, br.category, br.city, c.email::text AS to_email,
                 (SELECT coalesce(json_agg(cr.name ORDER BY bc.match_score DESC), '[]'::json) FROM ol_batch_creators bc JOIN ol_creators cr ON cr.id = bc.creator_id WHERE bc.batch_id = b.id) AS creators
            FROM ol_batches b JOIN ol_brands br ON br.id = b.brand_id JOIN ol_contacts c ON c.id = b.contact_id
           WHERE b.site_id = ${a.siteId!}::uuid AND b.status = ${q.status} ORDER BY b.created_at LIMIT 100`.execute(trx),
    );
    return { items: r.rows };
  }

  /** Approve (optionally after editing the words). Counts toward the "first N reviewed by hand" rule. */
  @Auth('staff') @Post('batches/:id/approve') @HttpCode(200)
  async approve(@CurrentActor() a: Actor, @Param('id', new ZodPipe(Uuid)) id: string, @Body(new ZodPipe(ApproveInput)) body: z.infer<typeof ApproveInput>) {
    requireRole(a, STAFF);
    const res = await this.db.forSite(a.siteId!, (trx) =>
      sql<{ id: string }>`
        UPDATE ol_batches SET status = 'approved', scheduled_for = now(), reviewed_by = ${`staff:${a.userId}`}, reviewed_at = now(), error = NULL,
               subject = coalesce(${body.subject ?? null}, subject),
               body = CASE WHEN ${body.body ?? null}::text IS NULL THEN body ELSE ${body.body ?? ''} END
         WHERE id = ${id}::uuid AND site_id = ${a.siteId!}::uuid AND status IN ('needs_review', 'held') RETURNING id`.execute(trx),
    );
    if (!res.rows.length) throw Problem.notFound('batch_not_reviewable', 'This email is not waiting for review');
    await this.db.forSite(a.siteId!, (trx) => sql`UPDATE ol_settings SET reviewed_count = reviewed_count + 1 WHERE site_id = ${a.siteId!}::uuid`.execute(trx));
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'approved', { batch_id: id, edited: !!(body.subject || body.body) });
    return { id, status: 'approved' };
  }

  @Auth('staff') @Post('batches/:id/reject') @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', new ZodPipe(Uuid)) id: string) {
    requireRole(a, STAFF);
    const res = await this.db.forSite(a.siteId!, (trx) =>
      sql`UPDATE ol_batches SET status = 'rejected', reviewed_by = ${`staff:${a.userId}`}, reviewed_at = now()
           WHERE id = ${id}::uuid AND site_id = ${a.siteId!}::uuid AND status IN ('needs_review', 'held', 'approved') RETURNING id`.execute(trx),
    );
    if (!res.rows.length) throw Problem.notFound('batch_not_reviewable', 'This email cannot be rejected now');
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'rejected', { batch_id: id });
    return { id, status: 'rejected' };
  }

  /** Replies the rules and the AI could not label ("other"), or any label, for a person to read. */
  @Auth('staff') @Get('replies')
  async replies(@CurrentActor() a: Actor, @Query(new ZodPipe(RepliesQuery)) q: z.infer<typeof RepliesQuery>) {
    requireRole(a, STAFF);
    const r = await this.db.forSite(a.siteId!, (trx) =>
      sql`SELECT r.id, r.received_at, r.from_addr, r.subject, r.text_excerpt, r.label, r.summary, br.name AS brand_name
            FROM ol_replies r JOIN ol_batches b ON b.id = r.batch_id JOIN ol_brands br ON br.id = b.brand_id
           WHERE r.site_id = ${a.siteId!}::uuid AND r.label = ${q.label} ORDER BY r.received_at DESC LIMIT 100`.execute(trx),
    );
    return { items: r.rows };
  }

  /** Everyone synced from the CloutLabs app, with their agent state and how much the agent has done for them. */
  @Auth('staff') @Get('creators')
  async creators(@CurrentActor() a: Actor) {
    requireRole(a, STAFF);
    const r = await this.db.forSite(a.siteId!, (trx) =>
      sql<CreatorRow & { leads: number; emails: number }>`
        SELECT c.*, (SELECT count(*) FROM ol_leads l WHERE l.creator_id = c.id)::int AS leads,
               (SELECT count(*) FROM ol_batch_creators bc JOIN ol_batches b ON b.id = bc.batch_id WHERE bc.creator_id = c.id AND b.status IN ('sent', 'bounced'))::int AS emails
          FROM ol_creators c WHERE c.site_id = ${a.siteId!}::uuid ORDER BY c.created_at DESC LIMIT 500`.execute(trx),
    );
    const now = new Date();
    return {
      items: r.rows.map((row) => {
        const c = toCreator(row);
        return { external_id: row.external_id, name: row.name, niche: row.niche, city: row.city, plan: row.plan, agent_state: agentState(c), tier: interactionTier(c, now), leads: row.leads, emails: row.emails };
      }),
    };
  }

  /** Brand import from the console. Same checks as the site-key import. */
  @Auth('staff') @Post('brands/import') @HttpCode(200)
  async importBrands(@CurrentActor() a: Actor, @Body(new ZodPipe(BrandsInput)) body: z.infer<typeof BrandsInput>) {
    requireRole(a, STAFF);
    const out = await this.brands.import(a.siteId!, body.brands);
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'brands_imported', { brands: body.brands.length, ...out });
    return out;
  }

  @Auth('staff') @Get('discovery')
  async discoveryRuns(@CurrentActor() a: Actor) {
    requireRole(a, STAFF);
    return this.discovery.recent(a.siteId!);
  }

  @Auth('staff') @Post('discovery') @HttpCode(202)
  async startDiscovery(@CurrentActor() a: Actor, @Body(new ZodPipe(DiscoveryInput)) body: z.infer<typeof DiscoveryInput>) {
    requireRole(a, ['admin']);
    const run = await this.discovery.start(a.siteId!, body.query, body.limit, `staff:${a.userId}`);
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'discovery_started', { run_id: run.id, query: body.query, limit: body.limit });
    return run;
  }

  @Auth('staff') @Get('forms')
  async formTargets(@CurrentActor() a: Actor, @Query(new ZodPipe(FormStatusQuery)) query: z.infer<typeof FormStatusQuery>) {
    requireRole(a, STAFF);
    return this.forms.list(a.siteId!, query.status);
  }

  @Auth('staff') @Get('form-replies')
  async formReplies(@CurrentActor() a: Actor) {
    requireRole(a, STAFF);
    return this.forms.listReplies(a.siteId!);
  }

  @Auth('staff') @Post('forms/:id/approve') @HttpCode(200)
  async approveForm(@CurrentActor() a: Actor, @Param('id', new ZodPipe(Uuid)) id: string, @Body(new ZodPipe(FormApprovalInput)) body: z.infer<typeof FormApprovalInput>) {
    requireRole(a, ['admin']);
    const result = await this.forms.approve(a.siteId!, id, `staff:${a.userId}`, body.permission_confirmed);
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'contact_form_permission_confirmed', { form_target_id: id });
    return result;
  }

  @Auth('staff') @Post('forms/:id/submit') @HttpCode(200)
  async submitForm(@CurrentActor() a: Actor, @Param('id', new ZodPipe(Uuid)) id: string, @Body(new ZodPipe(FormSubmissionInput)) body: z.infer<typeof FormSubmissionInput>) {
    requireRole(a, ['admin']);
    const result = await this.forms.submit(a.siteId!, id, `staff:${a.userId}`, body.creator_external_ids, body.message);
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'contact_form_submitted', { form_target_id: id, status: result.status, creators: body.creator_external_ids.length });
    return result;
  }

  @Auth('staff') @Get('settings')
  async settings(@CurrentActor() a: Actor) {
    requireRole(a, STAFF);
    const t = await this.limits.today(a.siteId!);
    if (!t) throw Problem.notFound('settings_missing', 'Run the seed: this site has no outreach settings');
    return { ...t.settings, today_cap: t.cap, cap_reason: t.reason, ramp_week: t.week, sent_today: t.sentToday, providers: t.providers };
  }

  /** The kill switch starts ON. Turn it off to let the agent plan, draft and send. */
  @Auth('staff') @Put('settings') @HttpCode(200)
  async update(@CurrentActor() a: Actor, @Body(new ZodPipe(SettingsInput)) body: z.infer<typeof SettingsInput>) {
    requireRole(a, ['admin']);
    await this.db.forSite(a.siteId!, (trx) =>
      sql`UPDATE ol_settings SET kill_switch = coalesce(${body.kill_switch ?? null}::boolean, kill_switch),
                 manual_review_first_n = coalesce(${body.manual_review_first_n ?? null}::int, manual_review_first_n)
           WHERE site_id = ${a.siteId!}::uuid`.execute(trx),
    );
    await this.events.audit(a.siteId!, `staff:${a.userId}`, 'settings_changed', body);
    return this.settings(a);
  }

  @Auth('staff') @Get('stats')
  async stats(@CurrentActor() a: Actor) {
    requireRole(a, STAFF);
    const r = await this.db.forSite(a.siteId!, (trx) =>
      sql<{ status: string; n: number }>`SELECT status, count(*)::int AS n FROM ol_batches WHERE site_id = ${a.siteId!}::uuid GROUP BY status`.execute(trx),
    );
    const replies = await this.db.forSite(a.siteId!, (trx) =>
      sql<{ label: string | null; n: number }>`SELECT label, count(*)::int AS n FROM ol_replies WHERE site_id = ${a.siteId!}::uuid GROUP BY label`.execute(trx),
    );
    const t = await this.limits.today(a.siteId!);
    return {
      batches: Object.fromEntries(r.rows.map((x) => [x.status, x.n])),
      replies: Object.fromEntries(replies.rows.map((x) => [x.label ?? 'unsorted', x.n])),
      today: t && { cap: t.cap, sent: t.sentToday, reason: t.reason, week: t.week, kill_switch: t.settings.kill_switch },
    };
  }
}

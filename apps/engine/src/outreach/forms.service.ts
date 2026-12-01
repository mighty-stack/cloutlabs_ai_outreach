import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { randomToken } from '../common/crypto';
import { Problem } from '../common/problem';
import { resolvesPublic } from '../common/safe-url';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { replyAddress } from './rows';
import { parsePublicForm } from './form-parser';

interface FormTarget {
  id: string;
  site_id: string;
  brand_id: string;
  form_url: string;
  permission_confirmed: boolean;
  target_status: string;
  last_submitted_at: Date | string | null;
  brand_name: string;
  brand_website: string | null;
  kill_switch: boolean;
  email_last_contacted_at: Date | string | null;
}

interface CreatorForForm {
  id: string;
  external_id: string;
  name: string;
}

type FormResult = { status: 'submitted' | 'needs_staff'; detail: string; responseStatus?: number };

const MAX_HTML_BYTES = 1_000_000;

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_HTML_BYTES) {
      await reader.cancel();
      throw new Error('Contact form page exceeded the 1 MB safety limit');
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

@Injectable()
export class OutreachForms {
  private readonly logger = new Logger('OutreachForms');
  private fetcher: typeof fetch = fetch;

  constructor(
    private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async list(siteId: string, status: string) {
    const r = await this.db.forSite(siteId, (trx) =>
      sql`SELECT f.id, f.form_url, f.source_url, f.status, f.permission_confirmed, f.created_at, f.last_submitted_at,
                 b.name AS brand_name, b.website AS brand_website,
                 latest.status AS latest_submission_status, latest.detail AS latest_submission_detail,
                 latest.response_status AS latest_response_status
            FROM ol_form_targets f JOIN ol_brands b ON b.id = f.brand_id
            LEFT JOIN LATERAL (
              SELECT status, detail, response_status FROM ol_form_submissions
               WHERE target_id = f.id ORDER BY created_at DESC LIMIT 1
            ) latest ON true
           WHERE f.site_id = ${siteId}::uuid AND f.status = ${status}
           ORDER BY f.created_at LIMIT 100`.execute(trx),
    );
    return { items: r.rows };
  }

  async listReplies(siteId: string) {
    const r = await this.db.forSite(siteId, (trx) =>
      sql`
        SELECT r.id, r.received_at, r.from_addr, r.subject, r.text_excerpt, b.name AS brand_name,
               coalesce((SELECT json_agg(c.name ORDER BY c.name)
                           FROM ol_form_submission_creators sc JOIN ol_creators c ON c.id = sc.creator_id
                          WHERE sc.submission_id = s.id), '[]'::json) AS creators
          FROM ol_form_replies r
          JOIN ol_form_submissions s ON s.id = r.submission_id
          JOIN ol_brands b ON b.id = s.brand_id
         WHERE r.site_id = ${siteId}::uuid
         ORDER BY r.received_at DESC LIMIT 100`.execute(trx),
    );
    return { items: r.rows };
  }

  async approve(siteId: string, targetId: string, actor: string, permissionConfirmed: boolean) {
    if (!permissionConfirmed) throw Problem.badRequest('permission_confirmation_required', 'Confirm the site permits partnership outreach');
    const updated = await this.db.forSite(siteId, (trx) =>
      sql<{ id: string }>`UPDATE ol_form_targets SET status = 'approved', permission_confirmed = true,
                 permission_reviewed_by = ${actor}, permission_reviewed_at = now()
         WHERE id = ${targetId}::uuid AND site_id = ${siteId}::uuid AND status IN ('needs_review', 'needs_staff')
         RETURNING id`.execute(trx),
    );
    if (!updated.rows.length) throw Problem.notFound('form_target_not_reviewable');
    return { id: targetId, status: 'approved' };
  }

  async submit(siteId: string, targetId: string, actor: string, creatorIds: string[], message: string): Promise<FormResult> {
    if (!this.config.OUTREACH_ENABLED || !this.config.OUTREACH_CONTACT_FORMS_ENABLED) {
      throw Problem.conflict('contact_form_sending_disabled', 'Enable email outreach and OUTREACH_CONTACT_FORMS_ENABLED before submitting forms');
    }
    const loaded = await this.db.forSite(siteId, (trx) =>
      sql<FormTarget>`SELECT f.id, f.site_id, f.brand_id, f.form_url, f.permission_confirmed, f.status AS target_status,
                 f.last_submitted_at, b.name AS brand_name, b.website AS brand_website, s.kill_switch,
                 b.last_contacted_at AS email_last_contacted_at
            FROM ol_form_targets f JOIN ol_brands b ON b.id = f.brand_id JOIN ol_settings s ON s.site_id = f.site_id
           WHERE f.id = ${targetId}::uuid AND f.site_id = ${siteId}::uuid`.execute(trx),
    );
    const target = loaded.rows[0];
    if (!target || target.target_status !== 'approved' || !target.permission_confirmed) {
      throw Problem.conflict('form_target_not_approved', 'This form needs staff permission review before submission');
    }
    if (target.kill_switch) throw Problem.conflict('outreach_kill_switch', 'The outreach kill switch is on');
    if (!target.brand_website) throw Problem.conflict('brand_website_missing', 'A verified brand website is required');
    if (target.last_submitted_at) throw Problem.conflict('form_already_submitted', 'This form target has already been submitted');
    if (target.email_last_contacted_at && Date.now() - new Date(target.email_last_contacted_at).getTime() < this.config.OUTREACH_BRAND_COOLDOWN_DAYS * 86_400_000) {
      throw Problem.conflict('brand_cooldown', 'This brand was contacted recently through another channel');
    }

    const distinctIds = [...new Set(creatorIds)];
    const creatorsResult = await this.db.forSite(siteId, (trx) =>
      sql<CreatorForForm>`SELECT id, external_id, name FROM ol_creators
         WHERE site_id = ${siteId}::uuid AND external_id = ANY(${distinctIds}::text[])
           AND consent_at IS NOT NULL AND NOT agent_paused AND deleted_at IS NULL`.execute(trx),
    );
    if (!distinctIds.length || creatorsResult.rows.length !== distinctIds.length) {
      throw Problem.conflict('creator_consent_required', 'Every selected creator must be active and have current outreach consent');
    }

    const id = randomToken(18);
    const replyTo = replyAddress(id, this.config.OUTREACH_REPLY_DOMAIN, 'form');
    const creatorNames = creatorsResult.rows.map((creator) => creator.name);
    const submissionMessage = [
      message.trim(),
      '',
      `CloutLabs is contacting you on behalf of ${creatorNames.join(', ')} to explore a creator partnership.`,
      `Please reply to ${replyTo} so we can coordinate with the creators.`,
    ].join('\n');
    const claim = await this.db.forSite(siteId, async (trx) => {
      const targetClaim = await sql<{ id: string }>`UPDATE ol_form_targets SET status = 'submitting'
        WHERE id = ${targetId}::uuid AND site_id = ${siteId}::uuid AND status = 'approved' AND permission_confirmed
        RETURNING id`.execute(trx);
      if (!targetClaim.rows.length) return false;
      const submission = await sql<{ id: string }>`INSERT INTO ol_form_submissions
          (site_id, target_id, brand_id, reply_token, message, status, created_by)
        VALUES (${siteId}::uuid, ${targetId}::uuid, ${target.brand_id}::uuid, ${id}, ${submissionMessage}, 'submitting', ${actor})
        RETURNING id`.execute(trx);
      for (const creator of creatorsResult.rows) {
        await sql`INSERT INTO ol_form_submission_creators (submission_id, creator_id, site_id)
          VALUES (${submission.rows[0].id}::uuid, ${creator.id}::uuid, ${siteId}::uuid)`.execute(trx);
      }
      return true;
    });
    if (!claim) throw Problem.conflict('form_submission_in_progress', 'Another form submission is already in progress');

    let result: FormResult;
    try {
      result = await this.send(target, id, submissionMessage, creatorsResult.rows.map((creator) => creator.id));
    } catch (error) {
      const detail = error instanceof Error ? error.message.slice(0, 250) : 'form_submission_failed';
      this.logger.warn(`Contact form submission ${id} failed: ${detail}`);
      await this.finish(targetId, id, 'failed', detail);
      if (error instanceof Problem) throw error;
      throw Problem.unavailable('contact_form_submission_failed', 'The form could not be submitted; the target was flagged for staff review');
    }
    await this.finish(targetId, id, result.status, result.detail, result.responseStatus);
    if (result.status === 'submitted') {
      await this.db.asEngine((trx) =>
        sql`UPDATE ol_brands SET last_contacted_at = now() WHERE id = ${target.brand_id}::uuid`.execute(trx),
      );
    }
    if (result.detail === 'daily_limit_reached') throw Problem.tooMany(3600, 'The daily contact-form submission limit has been reached');
    return result;
  }

  private async send(target: FormTarget, token: string, message: string, creatorIds: string[]): Promise<FormResult> {
    const pageUrl = new URL(target.form_url);
    if (!(await resolvesPublic(pageUrl.hostname))) return { status: 'needs_staff', detail: 'form_host_not_public' };
    const pageResponse = await this.fetcher(pageUrl, {
      headers: { 'user-agent': 'CloutLabs Outreach/1.0' },
      signal: AbortSignal.timeout(12_000),
      redirect: 'manual',
    });
    if (pageResponse.status >= 300 && pageResponse.status < 400) return { status: 'needs_staff', detail: 'form_page_redirected' };
    if ([401, 403, 429, 503].includes(pageResponse.status)) return { status: 'needs_staff', detail: `form_page_http_${pageResponse.status}` };
    if (!pageResponse.ok) throw new Error(`Contact form page answered HTTP ${pageResponse.status}`);
    const html = await readLimited(pageResponse);
    const parsed = parsePublicForm({
      html,
      pageUrl: pageUrl.toString(),
      brandUrl: target.brand_website!,
      fromName: this.config.OUTREACH_FROM_NAME,
      replyAddress: replyAddress(token, this.config.OUTREACH_REPLY_DOMAIN, 'form'),
      message,
    });
    if (parsed.kind === 'needs_staff') return { status: 'needs_staff', detail: parsed.reason };
    if (!(await resolvesPublic(new URL(parsed.action).hostname))) return { status: 'needs_staff', detail: 'form_action_not_public' };

    if (!(await this.stillAllowed(target.site_id, target.id, creatorIds))) return { status: 'needs_staff', detail: 'safety_check_changed' };
    if (!(await this.reserveDailySlot(target.id))) return { status: 'needs_staff', detail: 'daily_limit_reached' };
    const response = await this.fetcher(parsed.action, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'CloutLabs Outreach/1.0',
        referer: pageUrl.toString(),
      },
      body: parsed.fields.toString(),
      signal: AbortSignal.timeout(12_000),
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) return { status: 'needs_staff', detail: 'submission_redirected_for_review', responseStatus: response.status };
    if (!response.ok) throw new Error(`Contact form submission answered HTTP ${response.status}`);
    return { status: 'submitted', detail: 'accepted_by_brand_form', responseStatus: response.status };
  }

  private async reserveDailySlot(targetId: string): Promise<boolean> {
    return this.db.asEngine(async (trx) => {
      await sql`INSERT INTO ol_provider_daily (provider, day, daily_limit)
        VALUES ('contact_form', current_date, ${this.config.OUTREACH_CONTACT_FORM_DAILY_LIMIT}::int)
        ON CONFLICT (provider, day) DO UPDATE SET daily_limit = EXCLUDED.daily_limit`.execute(trx);
      const r = await sql`UPDATE ol_provider_daily SET sent = sent + 1
        WHERE provider = 'contact_form' AND day = current_date AND sent < daily_limit AND healthy
        RETURNING sent`.execute(trx);
      if (!r.rows.length) return false;
      const target = await sql`UPDATE ol_form_targets SET last_submitted_at = now()
        WHERE id = ${targetId}::uuid AND status = 'submitting' RETURNING id`.execute(trx);
      if (!target.rows.length) {
        await sql`UPDATE ol_provider_daily SET sent = greatest(sent - 1, 0)
          WHERE provider = 'contact_form' AND day = current_date`.execute(trx);
        return false;
      }
      return true;
    });
  }

  private async stillAllowed(siteId: string, targetId: string, creatorIds: string[]): Promise<boolean> {
    const r = await this.db.asEngine((trx) =>
      sql<{ valid: boolean }>`
        SELECT NOT s.kill_switch
           AND f.permission_confirmed AND f.status = 'submitting'
           AND (SELECT count(*) FROM ol_creators c
                 WHERE c.site_id = ${siteId}::uuid AND c.id = ANY(${creatorIds}::uuid[])
                   AND c.consent_at IS NOT NULL AND NOT c.agent_paused AND c.deleted_at IS NULL) = ${creatorIds.length}::int
           AND (b.last_contacted_at IS NULL OR b.last_contacted_at < now() - make_interval(days => ${this.config.OUTREACH_BRAND_COOLDOWN_DAYS}::int))
          AS valid
          FROM ol_form_targets f JOIN ol_brands b ON b.id = f.brand_id JOIN ol_settings s ON s.site_id = f.site_id
         WHERE f.id = ${targetId}::uuid AND f.site_id = ${siteId}::uuid`.execute(trx),
    );
    return r.rows[0]?.valid ?? false;
  }

  private finish(targetId: string, submissionToken: string, status: 'submitted' | 'needs_staff' | 'failed', detail: string, responseStatus?: number) {
    return this.db.asEngine(async (trx) => {
      await sql`UPDATE ol_form_submissions SET status = ${status}, detail = ${detail},
                   response_status = ${responseStatus ?? null}::int,
                   submitted_at = CASE WHEN ${status} = 'submitted' THEN now() ELSE NULL END
                 WHERE reply_token = ${submissionToken}`.execute(trx);
      await sql`UPDATE ol_form_targets SET status = ${status === 'submitted' ? 'submitted' : 'needs_staff'},
                   last_submitted_at = CASE WHEN ${status} = 'submitted' THEN now() ELSE last_submitted_at END
                 WHERE id = ${targetId}::uuid`.execute(trx);
    });
  }
}

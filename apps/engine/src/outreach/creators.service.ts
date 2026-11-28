import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Problem } from '../common/problem';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { agentState, canDo, Creator, interactionTier, freeWindowEnd } from './core';
import { OutreachEvents } from './events.service';
import { CreatorRow, toCreator } from './rows';

export interface UpsertCreator {
  name?: string;
  niche?: string | null;
  secondary_niches?: string[];
  city?: string | null;
  country?: string | null;
  followers?: number | null;
  engagement_rate?: number | null;
  completed_gigs?: number | null;
  min_rate?: number | null;
  platforms?: { name: string; handle?: string; followers?: number }[];
  portfolio_url?: string | null;
  profile_url?: string | null;
  clout_score?: number | null;
  tone?: 'friendly' | 'professional' | 'playful';
  consent?: { given: boolean; version?: string };
  agent_paused?: boolean;
  plan?: 'free' | 'pro';
  plan_expires_at?: string | null;
  free_window_ends_at?: string;
}

export interface Preferences {
  tone?: 'friendly' | 'professional' | 'playful';
  secondary_niches?: string[];
  min_rate?: number | null;
}

/** What the CloutLabs app does for a creator: sync, view, confirm, pause, consent, delete. The lock rules are applied here. */
@Injectable()
export class OutreachCreators {
  constructor(
    private readonly db: Db,
    private readonly events: OutreachEvents,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private locked(action: string): Problem {
    return new Problem(403, 'locked', 'This needs the Pro plan', `Upgrade to ${action.replace(/_/g, ' ')}.`);
  }

  private async row(siteId: string, externalId: string, includeDeleted = false): Promise<CreatorRow> {
    const r = await this.db.forSite(siteId, (trx) =>
      sql<CreatorRow>`SELECT * FROM ol_creators WHERE site_id = ${siteId}::uuid AND external_id = ${externalId}`.execute(trx),
    );
    const row = r.rows[0];
    if (!row || (!includeDeleted && row.deleted_at)) throw Problem.notFound('creator_not_found', 'This creator has not been synced yet');
    return row;
  }

  /** Create or update a creator from the CloutLabs app. Server to server: the app is the authority on consent and plan. */
  async upsert(siteId: string, externalId: string, input: UpsertCreator) {
    const r = await this.db.forSite(siteId, (trx) =>
      sql<CreatorRow>`SELECT * FROM ol_creators WHERE site_id = ${siteId}::uuid AND external_id = ${externalId} FOR UPDATE`.execute(trx),
    );
    const cur = r.rows[0];
    if (cur?.deleted_at) throw Problem.conflict('creator_deleted', 'This creator asked for their data to be deleted');
    if (!cur && !input.name) throw Problem.unprocessable('name_required', 'A new creator needs a name');

    const pick = <T>(next: T | undefined, current: T): T => (next === undefined ? current : next);
    const now = new Date();
    // The free week starts when the agent starts: the first time consent is given (unless the app sets the end itself).
    // A creator who consented before (even if they later withdrew) does not get a second free week.
    const newlyConsented = input.consent?.given === true && !cur?.consent_at && !cur?.consent_version;
    const inDays = new Date(now.getTime() + this.config.OUTREACH_FREE_WINDOW_DAYS * 86_400_000).toISOString();
    const freeEnds = input.free_window_ends_at ?? (newlyConsented ? inDays : cur ? new Date(cur.free_window_ends_at).toISOString() : inDays);
    const consentAt = input.consent === undefined ? (cur?.consent_at ?? null) : input.consent.given ? (cur?.consent_at ?? now.toISOString()) : null;
    const consentVersion = input.consent === undefined ? (cur?.consent_version ?? null) : input.consent.given ? (input.consent.version ?? cur?.consent_version ?? 'unversioned') : cur?.consent_version ?? null;

    const v = {
      name: pick(input.name, cur?.name ?? ''),
      niche: pick(input.niche, cur?.niche ?? null),
      secondary: pick(input.secondary_niches, cur?.secondary_niches ?? []),
      city: pick(input.city, cur?.city ?? null),
      country: pick(input.country, cur?.country ?? null),
      followers: pick(input.followers, cur?.followers ?? null),
      engagement: pick(input.engagement_rate, cur?.engagement_rate === null || cur?.engagement_rate === undefined ? null : Number(cur.engagement_rate)),
      gigs: pick(input.completed_gigs, cur?.completed_gigs ?? null),
      minRate: pick(input.min_rate, cur?.min_rate === null || cur?.min_rate === undefined ? null : Number(cur.min_rate)),
      platforms: pick(input.platforms, (Array.isArray(cur?.platforms) ? cur!.platforms : []) as unknown[]),
      portfolio: pick(input.portfolio_url, cur?.portfolio_url ?? null),
      profile: pick(input.profile_url, cur?.profile_url ?? null),
      score: pick(input.clout_score, cur?.clout_score ?? null),
      tone: pick(input.tone, cur?.tone ?? 'friendly'),
      paused: pick(input.agent_paused, cur?.agent_paused ?? false),
      plan: pick(input.plan, cur?.plan ?? 'free'),
      planEnds: pick(input.plan_expires_at, cur?.plan_expires_at ? new Date(cur.plan_expires_at).toISOString() : null),
    };

    const out = await this.db.forSite(siteId, (trx) =>
      sql<CreatorRow>`
        INSERT INTO ol_creators (site_id, external_id, name, niche, secondary_niches, city, country, followers, engagement_rate, completed_gigs,
                                 min_rate, platforms, portfolio_url, profile_url, clout_score, tone, consent_at, consent_version,
                                 agent_paused, free_window_ends_at, plan, plan_expires_at)
        VALUES (${siteId}::uuid, ${externalId}, ${v.name}, ${v.niche}, ${v.secondary}::text[], ${v.city}, ${v.country}, ${v.followers}::int, ${v.engagement}::numeric, ${v.gigs}::int,
                ${v.minRate}::numeric, ${JSON.stringify(v.platforms)}::jsonb, ${v.portfolio}, ${v.profile}, ${v.score}::smallint, ${v.tone}, ${consentAt}::timestamptz, ${consentVersion},
                ${v.paused}, ${freeEnds}::timestamptz, ${v.plan}, ${v.planEnds}::timestamptz)
        ON CONFLICT (site_id, external_id) DO UPDATE SET
          name = EXCLUDED.name, niche = EXCLUDED.niche, secondary_niches = EXCLUDED.secondary_niches, city = EXCLUDED.city, country = EXCLUDED.country,
          followers = EXCLUDED.followers, engagement_rate = EXCLUDED.engagement_rate, completed_gigs = EXCLUDED.completed_gigs, min_rate = EXCLUDED.min_rate,
          platforms = EXCLUDED.platforms, portfolio_url = EXCLUDED.portfolio_url, profile_url = EXCLUDED.profile_url, clout_score = EXCLUDED.clout_score,
          tone = EXCLUDED.tone, consent_at = EXCLUDED.consent_at, consent_version = EXCLUDED.consent_version, agent_paused = EXCLUDED.agent_paused,
          free_window_ends_at = EXCLUDED.free_window_ends_at, plan = EXCLUDED.plan, plan_expires_at = EXCLUDED.plan_expires_at
        RETURNING *`.execute(trx),
    );
    const row = out.rows[0];
    const changed: string[] = [];
    if (input.consent !== undefined) changed.push(input.consent.given ? 'consent_given' : 'consent_withdrawn');
    if (input.plan !== undefined && input.plan !== cur?.plan) changed.push('plan_changed');
    if (input.agent_paused !== undefined && input.agent_paused !== cur?.agent_paused) changed.push(input.agent_paused ? 'paused' : 'resumed');
    for (const action of changed) await this.events.audit(siteId, `creator:${externalId}`, action, action === 'plan_changed' ? { plan: row.plan } : {});
    return this.view(row);
  }

  async get(siteId: string, externalId: string) {
    return this.view(await this.row(siteId, externalId));
  }

  private view(row: CreatorRow) {
    const c = toCreator(row);
    const now = new Date();
    const tier = interactionTier(c, now, this.config.OUTREACH_FREE_WINDOW_DAYS);
    return {
      id: row.id,
      external_id: row.external_id,
      name: row.name,
      agent_state: agentState(c),
      tier,
      locked: tier === 'locked',
      free_window_ends_at: freeWindowEnd(c, this.config.OUTREACH_FREE_WINDOW_DAYS).toISOString(),
      plan: row.plan,
      plan_expires_at: row.plan_expires_at ? new Date(row.plan_expires_at).toISOString() : null,
      tone: row.tone,
      consent_at: row.consent_at ? new Date(row.consent_at).toISOString() : null,
    };
  }

  /** The creator's dashboard numbers. Always free, locked or not. */
  async summary(siteId: string, externalId: string) {
    const row = await this.row(siteId, externalId);
    const s = await this.db.forSite(siteId, (trx) =>
      sql<{ brands_contacted: number; replies: number; leads: number; new_leads: number; confirmed: number }>`
        SELECT
          (SELECT count(*) FROM ol_batch_creators bc JOIN ol_batches b ON b.id = bc.batch_id WHERE bc.creator_id = ${row.id}::uuid AND b.status IN ('sent', 'bounced'))::int AS brands_contacted,
          (SELECT count(*) FROM ol_batch_creators bc JOIN ol_replies r ON r.batch_id = bc.batch_id WHERE bc.creator_id = ${row.id}::uuid AND r.label IS DISTINCT FROM 'out_of_office')::int AS replies,
          (SELECT count(*) FROM ol_leads WHERE creator_id = ${row.id}::uuid)::int AS leads,
          (SELECT count(*) FROM ol_leads WHERE creator_id = ${row.id}::uuid AND status = 'new')::int AS new_leads,
          (SELECT count(*) FROM ol_leads WHERE creator_id = ${row.id}::uuid AND status = 'confirmed_available')::int AS confirmed`.execute(trx),
    );
    return { ...this.view(row), ...s.rows[0] };
  }

  /** Leads. Locked creators see that someone is interested, but not who, until they upgrade. */
  async leads(siteId: string, externalId: string) {
    const row = await this.row(siteId, externalId);
    const creator = toCreator(row);
    const reveal = canDo(creator, 'view_brand_contacts', new Date(), this.config.OUTREACH_FREE_WINDOW_DAYS).allowed;
    const r = await this.db.forSite(siteId, (trx) =>
      sql<{ id: string; status: string; created_at: Date; unlocked_at: Date | null; label: string | null; summary: string | null; brand_name: string; category: string | null; city: string | null; website: string | null }>`
        SELECT l.id, l.status, l.created_at, l.unlocked_at, rp.label, rp.summary, br.name AS brand_name, br.category, br.city, br.website
          FROM ol_leads l JOIN ol_batches b ON b.id = l.batch_id JOIN ol_brands br ON br.id = b.brand_id LEFT JOIN ol_replies rp ON rp.id = l.reply_id
         WHERE l.creator_id = ${row.id}::uuid ORDER BY l.created_at DESC LIMIT 100`.execute(trx),
    );
    return {
      locked: !reveal,
      leads: r.rows.map((l) => ({
        id: l.id,
        status: l.status,
        created_at: new Date(l.created_at).toISOString(),
        interest: l.label,
        category: l.category,
        city: l.city,
        ...(reveal ? { brand_name: l.brand_name, website: l.website, summary: l.summary } : { masked: true }),
      })),
    };
  }

  /** One lead in full. Needs the free window or Pro. First reveal is recorded. */
  async lead(siteId: string, externalId: string, leadId: string) {
    const row = await this.row(siteId, externalId);
    const g = canDo(toCreator(row), 'view_brand_contacts', new Date(), this.config.OUTREACH_FREE_WINDOW_DAYS);
    if (!g.allowed) throw this.locked('see brand contact details');
    const r = await this.db.forSite(siteId, (trx) =>
      sql<{ id: string; status: string; label: string | null; summary: string | null; text_excerpt: string | null; brand_name: string; website: string | null; contact_email: string; from_addr: string | null }>`
        UPDATE ol_leads l SET unlocked_at = coalesce(l.unlocked_at, now())
          FROM ol_batches b, ol_brands br, ol_contacts c, ol_replies rp
         WHERE l.id = ${leadId}::uuid AND l.creator_id = ${row.id}::uuid AND b.id = l.batch_id AND br.id = b.brand_id AND c.id = b.contact_id AND rp.id = l.reply_id
        RETURNING l.id, l.status, rp.label, rp.summary, rp.text_excerpt, br.name AS brand_name, br.website, c.email::text AS contact_email, rp.from_addr`.execute(trx),
    );
    if (!r.rows[0]) throw Problem.notFound('lead_not_found', 'There is no such lead');
    return r.rows[0];
  }

  /** "I'm available": always free. */
  async confirm(siteId: string, externalId: string, leadId: string) {
    const row = await this.row(siteId, externalId);
    const r = await this.db.forSite(siteId, (trx) =>
      sql<{ id: string; status: string }>`
        UPDATE ol_leads SET status = 'confirmed_available'
         WHERE id = ${leadId}::uuid AND creator_id = ${row.id}::uuid AND status = 'new' RETURNING id, status`.execute(trx),
    );
    if (r.rows[0]) {
      await this.events.audit(siteId, `creator:${externalId}`, 'lead_confirmed', { lead_id: leadId });
      return r.rows[0];
    }
    const existing = await this.db.forSite(siteId, (trx) => sql<{ id: string; status: string }>`SELECT id, status FROM ol_leads WHERE id = ${leadId}::uuid AND creator_id = ${row.id}::uuid`.execute(trx));
    if (!existing.rows[0]) throw Problem.notFound('lead_not_found', 'There is no such lead');
    return existing.rows[0];
  }

  /** Pause or resume. Always free. */
  async setPaused(siteId: string, externalId: string, paused: boolean) {
    const row = await this.row(siteId, externalId);
    await this.db.forSite(siteId, (trx) => sql`UPDATE ol_creators SET agent_paused = ${paused} WHERE id = ${row.id}::uuid`.execute(trx));
    await this.events.audit(siteId, `creator:${externalId}`, paused ? 'paused' : 'resumed');
    return this.get(siteId, externalId);
  }

  /** Give or withdraw consent. Withdrawing is always free and stops outreach at once. */
  async setConsent(siteId: string, externalId: string, given: boolean, version?: string) {
    return this.upsert(siteId, externalId, { consent: { given, version } });
  }

  /** Edit how the agent writes or targets. Free during the free window and on Pro. */
  async preferences(siteId: string, externalId: string, p: Preferences) {
    const row = await this.row(siteId, externalId);
    const creator: Creator = toCreator(row);
    if (p.tone !== undefined && !canDo(creator, 'edit_pitch', new Date(), this.config.OUTREACH_FREE_WINDOW_DAYS).allowed) throw this.locked('edit your pitch');
    if ((p.secondary_niches !== undefined || p.min_rate !== undefined) && !canDo(creator, 'edit_targets', new Date(), this.config.OUTREACH_FREE_WINDOW_DAYS).allowed) throw this.locked('edit your targets');
    return this.upsert(siteId, externalId, { tone: p.tone, secondary_niches: p.secondary_niches, min_rate: p.min_rate });
  }

  /** Erase a creator's personal details and stop everything. Always free. Emails already sent cannot be recalled. */
  async remove(siteId: string, externalId: string) {
    const row = await this.row(siteId, externalId, true);
    await this.db.forSite(siteId, async (trx) => {
      await sql`UPDATE ol_batches SET status = 'held', error = 'creator_inactive'
                 WHERE id IN (SELECT batch_id FROM ol_batch_creators WHERE creator_id = ${row.id}::uuid) AND status IN ('draft', 'needs_review', 'approved')`.execute(trx);
      await sql`DELETE FROM ol_leads WHERE creator_id = ${row.id}::uuid`.execute(trx);
      await sql`UPDATE ol_creators SET name = 'Deleted creator', niche = NULL, secondary_niches = '{}', city = NULL, country = NULL, followers = NULL,
                   engagement_rate = NULL, completed_gigs = NULL, min_rate = NULL, platforms = '[]'::jsonb, portfolio_url = NULL, profile_url = NULL,
                   clout_score = NULL, consent_at = NULL, plan = 'free', plan_expires_at = NULL, deleted_at = coalesce(deleted_at, now())
                 WHERE id = ${row.id}::uuid`.execute(trx);
    });
    await this.events.audit(siteId, `creator:${externalId}`, 'deleted');
  }
}

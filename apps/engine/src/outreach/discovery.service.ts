import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { QueueService, QUEUES } from '../queues/queue.service';
import { Problem } from '../common/problem';
import { resolvesPublic } from '../common/safe-url';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';
import { OutreachBrands, BrandInput } from './brands.service';

const HUNTER_MONTHLY_CREDITS = 50;
const APIFY_ACTOR = 'datagleaner~website-contact-details-scraper';
const MAX_DOMAINS = 50;
const APIFY_MAX_EVENT_PRICE_MICROS = 5_000;

type JsonObject = Record<string, unknown>;

interface DiscoveryRun {
  id: string;
  site_id: string;
  query: string;
  requested_limit: number;
  status: string;
  apify_run_id: string | null;
  apify_period_start: string | null;
  apify_reserved_usd: string;
}

export interface Candidate {
  name: string;
  domain: string;
  website: string;
  category: string | null;
  country: string | null;
  contacts: BrandInput['contacts'];
  contact_forms: NonNullable<BrandInput['contact_forms']>;
}

const object = (value: unknown): JsonObject | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null;

const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

function providerData(value: unknown): JsonObject {
  const root = object(value);
  const data = object(root?.data);
  if (!data) throw new Error('Provider response did not contain data');
  return data;
}

function normalizeDomain(value: unknown): string | null {
  const domain = text(value)?.toLowerCase().replace(/^www\./, '');
  if (!domain || domain.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return null;
  return domain;
}

function isGenericEmail(email: string): boolean {
  return /^(info|hello|contact|contactus|sales|partnerships|business|marketing|press|media|support|office|enquiries|inquiries|general|collab|pr)(?:[-+._][a-z0-9]+)*@/i.test(email);
}

export function normalizeHunterCompanies(value: unknown, limit: number): Candidate[] {
  const root = object(value);
  if (!root) throw new Error('Hunter Discover response was not an object');
  const seen = new Set<string>();
  return list(root.data).slice(0, limit).flatMap((raw) => {
    const row = object(raw);
    const domain = normalizeDomain(row?.domain);
    if (!row || !domain || seen.has(domain)) return [];
    seen.add(domain);
    return [{
      name: text(row.organization) ?? domain,
      domain,
      website: `https://${domain}`,
      category: text(row.industry),
      country: text(object(row.headquarters_location)?.country),
      contacts: [],
      contact_forms: [],
    }];
  });
}

export function normalizeApifyRows(value: unknown, allowedDomains: Set<string>): Map<string, Partial<Candidate>> {
  const out = new Map<string, Partial<Candidate>>();
  for (const raw of list(value)) {
    const row = object(raw);
    const domain = normalizeDomain(row?.domain);
    if (!row || !domain || !allowedDomains.has(domain)) continue;

    const emails = [
      ...list(row.emails).flatMap((entry) => {
        const detail = object(entry);
        const email = text(detail?.value);
        const kind = text(detail?.kind)?.toLowerCase();
        const genericKinds = new Set(['general', 'sales', 'support', 'press', 'hr', 'legal']);
        return email && kind && genericKinds.has(kind) && detail?.ownDomain !== false
          ? [{ email, source_url: text(detail?.foundOn) ?? `https://${domain}` }]
          : [];
      }),
      ...list(row.emailList).flatMap((entry) => {
        const email = text(entry);
        return email && isGenericEmail(email) ? [{ email, source_url: `https://${domain}` }] : [];
      }),
      ...(text(row.bestEmail) && isGenericEmail(text(row.bestEmail)!)
        ? [{ email: text(row.bestEmail)!, source_url: `https://${domain}` }]
        : []),
    ];
    const contacts = [...new Map(emails
      .filter((entry) => entry.email.toLowerCase().endsWith(`@${domain}`))
      .map((entry) => [entry.email.toLowerCase(), entry])).values()].slice(0, 5);

    const forms = list(row.contactForms ?? row.contact_forms ?? row.forms).flatMap((entry) => {
      const form = object(entry);
      const url = text(typeof entry === 'string' ? entry : form?.url ?? form?.formUrl);
      if (!url) return [];
      try {
        if (new URL(url).protocol !== 'https:') return [];
      } catch {
        return [];
      }
      return [{ url, source_url: text(form?.foundOn ?? form?.sourceUrl) ?? text(row.website) ?? `https://${domain}` }];
    });

    out.set(domain, {
      name: text(row.companyName) ?? undefined,
      contacts,
      contact_forms: forms,
    });
  }
  return out;
}

export function estimateApifyEventChargeMicros(value: unknown, allowedDomains: Set<string>, reservedMicros: number): number {
  const billableDomains = new Set<string>();
  for (const raw of list(value)) {
    const row = object(raw);
    const domain = normalizeDomain(row?.domain);
    const hasEmail = !!text(row?.bestEmail)
      || list(row?.emails).some((entry) => !!text(object(entry)?.value))
      || list(row?.emailList).some((entry) => !!text(entry));
    if (domain && allowedDomains.has(domain) && hasEmail) billableDomains.add(domain);
  }
  return Math.min(reservedMicros, billableDomains.size * APIFY_MAX_EVENT_PRICE_MICROS);
}

function monthlyStart(value = new Date()): string {
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function toMicros(value: number): number {
  return Math.ceil(value * 1_000_000);
}

@Injectable()
export class OutreachDiscovery {
  private readonly logger = new Logger('OutreachDiscovery');

  constructor(
    private readonly db: Db,
    private readonly queues: QueueService,
    private readonly brands: OutreachBrands,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async start(siteId: string, query: string, limit: number, actor: string) {
    if (!this.config.OUTREACH_DISCOVERY_ENABLED) throw Problem.conflict('discovery_disabled', 'Enable OUTREACH_DISCOVERY_ENABLED before starting discovery');
    if (!this.config.HUNTER_API_KEY) throw Problem.unavailable('hunter_not_configured', 'HUNTER_API_KEY is required for discovery');

    const inserted = await this.db.forSite(siteId, (trx) =>
      sql<{ id: string }>`INSERT INTO ol_discovery_runs (site_id, query, requested_limit, created_by)
        VALUES (${siteId}::uuid, ${query}, ${limit}::int, ${actor}) RETURNING id`.execute(trx),
    );
    const id = inserted.rows[0].id;
    try {
      await this.queues.add(QUEUES.discovery, 'run', { runId: id }, { jobId: `discovery-${id}` });
    } catch (error) {
      await this.db.asEngine((trx) =>
        sql`UPDATE ol_discovery_runs SET status = 'failed', error = 'queue_unavailable', completed_at = now() WHERE id = ${id}::uuid`.execute(trx),
      );
      throw error;
    }
    return { id, status: 'queued' };
  }

  async recent(siteId: string) {
    const r = await this.db.forSite(siteId, (trx) =>
      sql`SELECT id, query, requested_limit, status, hunter_results, apify_results, brands_created,
                 contacts_added, form_targets_added, hunter_credits_used, apify_charge_usd,
                 error, created_at, started_at, completed_at
            FROM ol_discovery_runs WHERE site_id = ${siteId}::uuid
           ORDER BY created_at DESC LIMIT 50`.execute(trx),
    );
    return { items: r.rows };
  }

  async run(runId: string): Promise<{ status: string }> {
    const loaded = await this.db.asEngine((trx) =>
      sql<DiscoveryRun>`SELECT id, site_id, query, requested_limit, status, apify_run_id, apify_period_start, apify_reserved_usd
        FROM ol_discovery_runs WHERE id = ${runId}::uuid`.execute(trx),
    );
    const run = loaded.rows[0];
    if (!run || run.status === 'completed' || run.status === 'failed') return { status: run?.status ?? 'missing' };

    await this.db.asEngine((trx) =>
      sql`UPDATE ol_discovery_runs SET status = 'running', started_at = coalesce(started_at, now()), error = NULL
        WHERE id = ${runId}::uuid`.execute(trx),
    );

    try {
      const discovered = await this.hunterDiscover(run.query, run.requested_limit);
      const discoveredCandidates = normalizeHunterCompanies(discovered, run.requested_limit);
      const candidates: Candidate[] = [];
      for (const candidate of discoveredCandidates) {
        if (await this.isPublicDomain(candidate.domain)) candidates.push(candidate);
        else this.logger.warn(`Hunter returned a domain that does not resolve to a public address: ${candidate.domain}`);
      }
      let hunterCredits = 0;
      let apifyRows = new Map<string, Partial<Candidate>>();
      let apifyChargeUsd = 0;
      let brandsCreated = 0;
      let contactsAdded = 0;
      let formTargetsAdded = 0;

      if (this.config.APIFY_API_TOKEN && this.config.APIFY_MONTHLY_EVENT_BUDGET_USD > 0 && candidates.length) {
        const result = await this.apifyScrape(run, candidates.map((c) => c.domain));
        apifyRows = normalizeApifyRows(result.items, new Set(candidates.map((c) => c.domain)));
        apifyChargeUsd = result.chargeUsd;
      }

      for (const candidate of candidates) {
        const enriched = apifyRows.get(candidate.domain);
        candidate.name = enriched?.name ?? candidate.name;
        candidate.contacts = enriched?.contacts ?? [];
        candidate.contact_forms = (enriched?.contact_forms ?? []).filter((form) => this.sameBrandHost(form.url, candidate.domain));

        if (!candidate.contacts.length) {
          const found = await this.hunterDomainSearch(candidate.domain);
          candidate.contacts = found.contacts;
          hunterCredits += found.credits;
        }

        const imported = await this.brands.import(run.site_id, [{
          name: candidate.name,
          category: candidate.category,
          country: candidate.country,
          website: candidate.website,
          source: enriched ? 'apify' : 'hunter',
          contacts: candidate.contacts,
          contact_forms: candidate.contact_forms,
        }]);
        brandsCreated += imported.brands_created;
        contactsAdded += imported.contacts_added;
        formTargetsAdded += imported.form_targets_added;
      }

      await this.db.asEngine((trx) =>
        sql`UPDATE ol_discovery_runs SET status = 'completed', hunter_results = ${candidates.length}::int,
                   apify_results = ${apifyRows.size}::int, hunter_credits_used = ${hunterCredits}::numeric,
                   apify_charge_usd = ${apifyChargeUsd}::numeric,
                   brands_created = ${brandsCreated}::int,
                   contacts_added = ${contactsAdded}::int,
                   form_targets_added = ${formTargetsAdded}::int,
                   completed_at = now()
         WHERE id = ${runId}::uuid`.execute(trx),
      );
      return { status: 'completed' };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'provider_error';
      this.logger.error(`Discovery run ${runId} failed: ${message}`);
      await this.finalizeApifyReservation(runId);
      await this.db.asEngine((trx) =>
        sql`UPDATE ol_discovery_runs SET status = 'failed', error = ${message}, completed_at = now() WHERE id = ${runId}::uuid`.execute(trx),
      );
      throw error;
    }
  }

  private async hunterDiscover(query: string, limit: number): Promise<unknown> {
    const response = await fetch('https://api.hunter.io/v2/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-API-KEY': this.config.HUNTER_API_KEY! },
      body: JSON.stringify({ query, limit: Math.min(limit, MAX_DOMAINS) }),
      signal: AbortSignal.timeout(20_000),
      redirect: 'manual',
    });
    if (!response.ok) throw new Error(`Hunter Discover answered HTTP ${response.status}`);
    return response.json();
  }

  private async hunterDomainSearch(domain: string): Promise<{ contacts: BrandInput['contacts']; credits: number }> {
    const period = monthlyStart();
    const reserved = await this.reserveFixed('hunter', period, 1, HUNTER_MONTHLY_CREDITS);
    if (!reserved) return { contacts: [], credits: 0 };

    const url = new URL('https://api.hunter.io/v2/domain-search');
    url.searchParams.set('domain', domain);
    url.searchParams.set('type', 'generic');
    url.searchParams.set('provenance', 'found');
    url.searchParams.set('limit', '1');
    let credits = 1;
    try {
      const response = await fetch(url, {
        headers: { 'X-API-KEY': this.config.HUNTER_API_KEY! },
        signal: AbortSignal.timeout(15_000),
        redirect: 'manual',
      });
      const creditHeader = response.headers.get('X-Credits-Used');
      if (creditHeader !== null) {
        const headerCost = Number(creditHeader);
        if (Number.isFinite(headerCost) && headerCost >= 0) credits = headerCost;
      }
      if (!response.ok) throw new Error(`Hunter Domain Search answered HTTP ${response.status}`);
      const data = providerData(await response.json());
      const contacts = list(data.emails).flatMap((raw) => {
        const entry = object(raw);
        const email = text(entry?.value);
        if (!email || entry?.type !== 'generic' || entry?.provenance !== 'found' || !email.toLowerCase().endsWith(`@${domain}`)) return [];
        const source = list(entry.sources).map(object).find((s) => text(s?.uri));
        const sourceUrl = text(source?.uri);
        return [{ email, ...(sourceUrl ? { source_url: sourceUrl } : {}) }];
      });
      await this.settle('hunter', period, 1, credits);
      return { contacts, credits };
    } catch (error) {
      await this.settle('hunter', period, 1, credits);
      throw error;
    }
  }

  private async apifyScrape(run: DiscoveryRun, domains: string[]): Promise<{ items: unknown; chargeUsd: number }> {
    const token = this.config.APIFY_API_TOKEN;
    if (!token || this.config.APIFY_MONTHLY_EVENT_BUDGET_USD <= 0) return { items: [], chargeUsd: 0 };

    let runId = run.apify_run_id;
    let periodStart = run.apify_period_start;
    let reservedUsd = Number(run.apify_reserved_usd);
    let payload: unknown;
    if (runId) {
      payload = await this.apifyRequest(`/actor-runs/${encodeURIComponent(runId)}`, token);
    } else {
      const account = await this.apifyRequest('/users/me/limits', token);
      const accountData = providerData(account);
      periodStart = text(object(accountData.monthlyUsageCycle)?.startAt)?.slice(0, 10) ?? monthlyStart();
      if (this.config.APIFY_MONTHLY_EVENT_BUDGET_USD < 0.005) {
        throw new Error('Apify event-charge budget is below the Actor minimum');
      }
      reservedUsd = await this.reserveAvailable(run.id, periodStart, this.config.APIFY_MONTHLY_EVENT_BUDGET_USD);
      if (reservedUsd <= 0) throw new Error('Apify monthly event-charge budget is exhausted');
      const params = new URLSearchParams({
        waitForFinish: '60',
        timeout: '180',
        maxTotalChargeUsd: reservedUsd.toFixed(6),
      });
      try {
        payload = await this.apifyRequest(`/acts/${encodeURIComponent(APIFY_ACTOR)}/runs?${params}`, token, {
          method: 'POST',
          body: JSON.stringify({
            websites: domains.slice(0, MAX_DOMAINS),
            maxPagesPerSite: 4,
            enrichSocialProfiles: false,
          }),
        });
      } catch (error) {
        await this.finalizeApifyReservation(run.id);
        throw error;
      }
      const runData = providerData(payload);
      runId = text(runData.id) ?? null;
      if (!runId) {
        await this.finalizeApifyReservation(run.id);
        throw new Error('Apify did not return a run identifier');
      }
      await this.db.asEngine((trx) =>
        sql`UPDATE ol_discovery_runs SET apify_run_id = ${runId}
             WHERE id = ${run.id}::uuid`.execute(trx),
      );
    }

    let runData = providerData(payload);
    for (let attempt = 0; attempt < 5 && !this.isTerminalApifyStatus(text(runData.status)); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      payload = await this.apifyRequest(`/actor-runs/${encodeURIComponent(runId!)}?waitForFinish=60`, token);
      runData = providerData(payload);
    }

    const status = text(runData.status);
    let items: unknown = [];
    let actualMicros = toMicros(reservedUsd);
    if (status === 'SUCCEEDED') {
      const datasetId = text(runData.defaultDatasetId);
      try {
        if (!datasetId) throw new Error('Apify Actor did not return a dataset');
        items = await this.apifyRequest(`/datasets/${encodeURIComponent(datasetId)}/items?format=json&clean=true&limit=${MAX_DOMAINS}`, token);
        actualMicros = estimateApifyEventChargeMicros(items, new Set(domains), toMicros(reservedUsd));
      } catch (error) {
        await this.finalizeApifyReservation(run.id);
        throw error;
      }
    }

    const actualUsd = actualMicros / 1_000_000;
    await this.finalizeApifyReservation(run.id, actualUsd);

    if (status !== 'SUCCEEDED') throw new Error(`Apify Actor ended with status ${status ?? 'unknown'}`);
    return { items, chargeUsd: actualUsd };
  }

  private async apifyRequest(path: string, token: string, init: RequestInit = {}): Promise<unknown> {
    const response = await fetch(`https://api.apify.com/v2${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}), ...(init.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(70_000),
      redirect: 'manual',
    });
    if (!response.ok) throw new Error(`Apify answered HTTP ${response.status}`);
    return response.json();
  }

  private isTerminalApifyStatus(status: string | null): boolean {
    return !!status && ['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'].includes(status);
  }

  private async reserveFixed(provider: 'hunter', period: string, amount: number, budget: number): Promise<number> {
    return this.db.asEngine(async (trx) => {
      await sql`INSERT INTO ol_discovery_usage_monthly (provider, period_start, budget)
        VALUES (${provider}, ${period}::date, ${budget}::numeric)
        ON CONFLICT (provider, period_start) DO UPDATE SET budget = EXCLUDED.budget`.execute(trx);
      const updated = await sql<{ reserved: string }>`
        UPDATE ol_discovery_usage_monthly
           SET reserved = reserved + ${amount}::numeric, updated_at = now()
         WHERE provider = ${provider} AND period_start = ${period}::date
           AND used + reserved + ${amount}::numeric <= ${budget}::numeric
         RETURNING reserved`.execute(trx);
      return updated.rows.length ? amount : 0;
    });
  }

  private async reserveAvailable(runId: string, period: string, budget: number): Promise<number> {
    return this.db.asEngine(async (trx) => {
      await sql`INSERT INTO ol_discovery_usage_monthly (provider, period_start, budget)
        VALUES ('apify', ${period}::date, ${budget}::numeric)
        ON CONFLICT (provider, period_start) DO UPDATE SET budget = EXCLUDED.budget`.execute(trx);
      const current = await sql<{ available: string }>`
        SELECT greatest(0, budget - used - reserved)::text AS available
          FROM ol_discovery_usage_monthly
         WHERE provider = 'apify' AND period_start = ${period}::date
         FOR UPDATE`.execute(trx);
      const available = Number(current.rows[0]?.available ?? 0);
      if (available <= 0) return 0;
      await sql`UPDATE ol_discovery_usage_monthly SET reserved = reserved + ${available}::numeric, updated_at = now()
         WHERE provider = 'apify' AND period_start = ${period}::date`.execute(trx);
      const run = await sql`UPDATE ol_discovery_runs
        SET apify_period_start = ${period}::date, apify_reserved_usd = ${available}::numeric
        WHERE id = ${runId}::uuid AND status = 'running' RETURNING id`.execute(trx);
      if (!run.rows.length) throw new Error('Could not persist Apify budget reservation');
      return available;
    });
  }

  private async finalizeApifyReservation(runId: string, chargeUsd?: number): Promise<void> {
    await this.db.asEngine(async (trx) => {
      const locked = await sql<{ period_start: string; reserved_usd: string }>`
        SELECT apify_period_start::text AS period_start, apify_reserved_usd::text AS reserved_usd
          FROM ol_discovery_runs WHERE id = ${runId}::uuid FOR UPDATE`.execute(trx);
      const reservation = locked.rows[0];
      const reserved = Number(reservation?.reserved_usd ?? 0);
      if (!reservation?.period_start || reserved <= 0) return;
      const charge = chargeUsd ?? reserved;
      if (!Number.isFinite(charge) || charge < 0 || charge > reserved) {
        throw new Error('Apify charge is outside the reserved monthly budget');
      }
      const settled = await sql`UPDATE ol_discovery_usage_monthly
        SET reserved = greatest(0, reserved - ${reserved}::numeric),
            used = used + ${charge}::numeric, updated_at = now()
        WHERE provider = 'apify' AND period_start = ${reservation.period_start}::date`.execute(trx);
      if (!Number(settled.numAffectedRows ?? 0)) throw new Error('Apify monthly usage reservation is missing');
      await sql`UPDATE ol_discovery_runs SET apify_charge_usd = ${charge}::numeric, apify_reserved_usd = 0
        WHERE id = ${runId}::uuid`.execute(trx);
    });
  }

  private async settle(provider: 'hunter', period: string, reserved: number, actual: number): Promise<void> {
    await this.db.asEngine((trx) =>
      sql`UPDATE ol_discovery_usage_monthly
             SET reserved = greatest(0, reserved - ${reserved}::numeric),
                 used = used + ${actual}::numeric,
                 updated_at = now()
           WHERE provider = ${provider} AND period_start = ${period}::date`.execute(trx),
    );
  }

  private async isPublicDomain(domain: string): Promise<boolean> {
    return resolvesPublic(domain);
  }

  private sameBrandHost(raw: string, domain: string): boolean {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
      return host === domain || host.endsWith(`.${domain}`);
    } catch {
      return false;
    }
  }

}

import { Injectable } from '@nestjs/common';
import { promises as dns } from 'node:dns';
import { sql } from 'kysely';
import { Problem } from '../common/problem';
import { assertPublicHttpsUrl, resolvesPublic } from '../common/safe-url';
import { Db } from '../db/db.service';

export interface BrandInput {
  name: string;
  category?: string | null;
  niches_wanted?: string[];
  city?: string | null;
  country?: string | null;
  website?: string | null;
  budget_max?: number | null;
  source?: string;
  contacts: { email: string; source_url?: string }[];
  contact_forms?: { url: string; source_url?: string }[];
}

const SYNTAX = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
// Addresses that are never worth emailing: automated or system mailboxes.
const NEVER = /^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|abuse|bounce)s?@/i;

export type MxLookup = (domain: string) => Promise<boolean>;

const defaultMx: MxLookup = async (domain) => {
  try {
    const rows = await dns.resolveMx(domain);
    return rows.length > 0;
  } catch {
    return false;
  }
};

/** Brand and contact import, with a free check that each address looks real (syntax and a mail server for the domain). */
@Injectable()
export class OutreachBrands {
  /** Swapped in tests. */
  mx: MxLookup = defaultMx;

  constructor(private readonly db: Db) {}

  async verify(email: string): Promise<{ ok: boolean; reason?: string }> {
    const e = email.trim().toLowerCase();
    if (!SYNTAX.test(e)) return { ok: false, reason: 'bad_syntax' };
    if (NEVER.test(e)) return { ok: false, reason: 'system_address' };
    return (await this.mx(e.split('@')[1])) ? { ok: true } : { ok: false, reason: 'no_mail_server' };
  }

  async import(siteId: string, brands: BrandInput[]) {
    const out = { brands_created: 0, contacts_added: 0, contacts_unverified: 0, contacts_suppressed: 0, contacts_duplicate: 0, form_targets_added: 0, form_targets_duplicate: 0 };
    for (const b of brands) {
      const brandId = await this.db.forSite(siteId, async (trx) => {
        // The same business (name and city) is one brand, however many times it is imported.
        const existing = await sql<{ id: string }>`SELECT id FROM ol_brands WHERE site_id = ${siteId}::uuid AND lower(name) = lower(${b.name}) AND coalesce(lower(city), '') = coalesce(lower(${b.city ?? null}), '')`.execute(trx);
        if (existing.rows[0]) return existing.rows[0].id;
        const row = await sql<{ id: string }>`
          INSERT INTO ol_brands (site_id, name, category, niches_wanted, city, country, website, budget_max, source)
          VALUES (${siteId}::uuid, ${b.name}, ${b.category ?? null}, ${b.niches_wanted ?? []}::text[], ${b.city ?? null}, ${b.country ?? null},
                  ${b.website ?? null}, ${b.budget_max ?? null}::numeric, ${b.source ?? 'import'}) RETURNING id`.execute(trx);
        out.brands_created++;
        return row.rows[0].id;
      });

      for (const c of b.contacts ?? []) {
        const email = c.email.trim().toLowerCase();
        const check = await this.verify(email);
        const suppressed = await this.db.asEngine((trx) => sql`SELECT 1 FROM email_suppressions WHERE address = ${email}`.execute(trx));
        const res = await this.db.forSite(siteId, (trx) =>
          sql<{ id: string }>`
            INSERT INTO ol_contacts (site_id, brand_id, email, email_verified, source_url, unsubscribed_at)
            VALUES (${siteId}::uuid, ${brandId}::uuid, ${email}, ${check.ok}, ${c.source_url ?? null}, ${suppressed.rows.length ? sql`now()` : null})
            ON CONFLICT (site_id, email) DO NOTHING RETURNING id`.execute(trx),
        );
        if (!res.rows.length) { out.contacts_duplicate++; continue; }
        out.contacts_added++;
        if (!check.ok) out.contacts_unverified++;
        if (suppressed.rows.length) out.contacts_suppressed++;
      }

      for (const form of b.contact_forms ?? []) {
        const url = assertPublicHttpsUrl(form.url, 'contact form URL');
        if (!(await resolvesPublic(url.hostname))) {
          throw Problem.unprocessable('unsafe_contact_form_url', 'Contact form URL must resolve to a public address');
        }
        const res = await this.db.forSite(siteId, (trx) =>
          sql<{ id: string }>`
            INSERT INTO ol_form_targets (site_id, brand_id, form_url, source_url)
            VALUES (${siteId}::uuid, ${brandId}::uuid, ${url.toString()}, ${form.source_url ?? null})
            ON CONFLICT (site_id, form_url) DO NOTHING RETURNING id`.execute(trx),
        );
        if (res.rows.length) out.form_targets_added++;
        else out.form_targets_duplicate++;
      }
    }
    return out;
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import { sql } from 'kysely';
import { randomToken, sha256Hex } from '../common/crypto';
import { Problem } from '../common/problem';
import { assertPublicHttpsUrl, Resolver, resolvesPublic } from '../common/safe-url';
import { SecretBox } from '../common/secretbox';
import { AppConfig, CONFIG } from '../config/config';
import { Db } from '../db/db.service';

export const EVENT_TYPES = ['outreach.lead_created', 'outreach.batch_sent'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const MAX_ENDPOINTS = 5;
const RETRY_FOR_MS = 24 * 3600_000;
const TIMEOUT_MS = 10_000;

/** Stable IDs make webhook deliveries idempotent for a given event and business key. */
export function eventId(type: string, key: string): string {
  const h = createHash('sha256').update(`${type}|${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** `t=<unix>,v1=<hex HMAC-SHA256 of "t.body">` — what partners check on every delivery. */
export function signature(secret: string, body: string, at = Math.floor(Date.now() / 1000)): string {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

/** Wait after the nth failed try: 30s, 1m, 2m … up to 2 hours, for 24 hours in all. */
export function retryDelayMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 2 * 3600_000);
}

/** Outbound webhook endpoint registration and reliable delivery for the CloutLabs app. */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger('Webhooks');
  private readonly box: SecretBox;
  /** Swapped in tests. */
  fetchFn: typeof fetch = fetch;
  resolve?: Resolver;

  constructor(
    private readonly db: Db,
    @Inject(CONFIG) config: AppConfig,
  ) {
    this.box = new SecretBox(config.SECRETS_KEY);
  }

  async list(siteId: string) {
    const rows = await this.db.forSite(siteId, (trx) =>
      trx.selectFrom('webhook_endpoints').select(['id', 'url', 'events', 'enabled', 'created_at'])
        .where('site_id', '=', siteId).orderBy('created_at').execute(),
    );
    return rows.map(endpointView);
  }

  async create(siteId: string, input: { url: string; events: EventType[] }) {
    const url = assertPublicHttpsUrl(input.url).toString();
    const secret = `whsec_${randomToken(24)}`;
    const row = await this.db.forSite(siteId, async (trx) => {
      const count = await trx.selectFrom('webhook_endpoints').select(sql<number>`count(*)::int`.as('n'))
        .where('site_id', '=', siteId).executeTakeFirstOrThrow();
      if (count.n >= MAX_ENDPOINTS) throw Problem.conflict('too_many_endpoints', `A site can have up to ${MAX_ENDPOINTS} webhook endpoints. Delete one first.`);
      return trx.insertInto('webhook_endpoints')
        .values({ site_id: siteId, url, events: [...new Set(input.events)], secret_hash: sha256Hex(secret), secret_ciphertext: this.box.seal(secret) })
        .returning(['id', 'url', 'events', 'enabled', 'created_at']).executeTakeFirstOrThrow();
    });
    return { ...endpointView(row), secret };
  }

  async remove(siteId: string, endpointId: string) {
    const row = await this.db.forSite(siteId, (trx) =>
      trx.deleteFrom('webhook_endpoints').where('id', '=', endpointId).where('site_id', '=', siteId)
        .returning('id').executeTakeFirst(),
    );
    if (!row) throw Problem.notFound('endpoint_not_found', 'There is no webhook endpoint here');
  }

  /** Send due deliveries. Event creation is handled atomically by the outreach event writer. */
  async deliver(limit = 100): Promise<{ delivered: number; retrying: number; failed: number }> {
    const due = await this.db.asEngine((trx) =>
      trx.selectFrom('webhook_deliveries as d').innerJoin('webhook_endpoints as e', 'e.id', 'd.endpoint_id')
        .select(['d.id', 'd.payload', 'd.attempts', 'd.created_at', 'e.url', 'e.secret_ciphertext', 'e.enabled'])
        .where('d.status', '=', 'pending').where('d.next_attempt_at', '<=', sql<Date>`now()`)
        .orderBy('d.next_attempt_at').limit(limit).execute(),
    );
    const tally = { delivered: 0, retrying: 0, failed: 0 };
    for (const delivery of due) {
      if (!delivery.enabled || !delivery.secret_ciphertext) {
        await this.finish(delivery.id, 'failed', 'endpoint_removed');
        tally.failed++;
        continue;
      }
      const error = await this.post(delivery.url, this.box.open(delivery.secret_ciphertext), JSON.stringify(delivery.payload));
      if (!error) {
        await this.db.asEngine((trx) => trx.updateTable('webhook_deliveries')
          .set({ status: 'delivered', delivered_at: sql`now()`, attempts: delivery.attempts + 1, last_error: null })
          .where('id', '=', delivery.id).execute());
        tally.delivered++;
        continue;
      }
      const attempts = delivery.attempts + 1;
      const next = Date.now() + retryDelayMs(attempts);
      if (next - new Date(delivery.created_at as unknown as string).getTime() > RETRY_FOR_MS) {
        await this.finish(delivery.id, 'failed', error, attempts);
        tally.failed++;
      } else {
        await this.db.asEngine((trx) => trx.updateTable('webhook_deliveries')
          .set({ attempts, last_error: error.slice(0, 300), next_attempt_at: new Date(next) })
          .where('id', '=', delivery.id).execute());
        tally.retrying++;
      }
    }
    if (tally.failed) this.logger.warn(`${tally.failed} webhook deliveries gave up after 24 hours`);
    return tally;
  }

  private async finish(id: string, status: 'failed', error: string, attempts?: number) {
    await this.db.asEngine((trx) => trx.updateTable('webhook_deliveries')
      .set({ status, last_error: error.slice(0, 300), ...(attempts ? { attempts } : {}) })
      .where('id', '=', id).execute());
  }

  /** Returns null on a 2xx, or why it failed. */
  private async post(url: string, secret: string, body: string): Promise<string | null> {
    const u = new URL(url);
    if (!(await resolvesPublic(u.hostname, this.resolve))) return 'address_not_public';
    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'content-type': 'application/json', 'user-agent': 'cloutlabs-outreach-webhooks/1', 'x-ijobs-signature': signature(secret, body) },
      });
      await response.body?.cancel().catch(() => undefined);
      return response.status >= 200 && response.status < 300 ? null : `http_${response.status}`;
    } catch (error) {
      return (error as Error).name === 'TimeoutError' ? 'timeout' : `network:${(error as Error).message}`.slice(0, 200);
    }
  }
}

function endpointView(row: { id: string; url: string; events: string[]; enabled: boolean; created_at: unknown }) {
  return { id: row.id, url: row.url, events: row.events, enabled: row.enabled, created_at: new Date(row.created_at as string).toISOString() };
}

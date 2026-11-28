import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Db } from '../db/db.service';
import { eventId } from '../partner/webhooks.service';

export type OutreachEventType = 'outreach.lead_created' | 'outreach.batch_sent';

/** The audit trail, and webhook events to the CloutLabs app (delivered by the existing webhook worker). */
@Injectable()
export class OutreachEvents {
  constructor(private readonly db: Db) {}

  async audit(siteId: string, actor: string, action: string, detail: Record<string, unknown> = {}): Promise<void> {
    await this.db.asEngine((trx) =>
      sql`INSERT INTO ol_audit (site_id, actor, action, detail) VALUES (${siteId}::uuid, ${actor}, ${action}, ${JSON.stringify(detail)}::jsonb)`.execute(trx),
    );
  }

  /**
   * Queue one event for every webhook endpoint the site registered for it. `key` makes the event id
   * stable, so sending the same fact twice never delivers it twice.
   */
  async emit(siteId: string, type: OutreachEventType, creatorExternalId: string, key: string, data: Record<string, unknown>): Promise<void> {
    const id = eventId(type, key);
    const createdAt = new Date().toISOString();
    await this.db.asEngine((trx) =>
      sql`INSERT INTO webhook_deliveries (endpoint_id, event, event_id, payload)
          SELECT ep.id, ${type}::text, ${id}::uuid,
                 jsonb_build_object('id', ${id}::text, 'type', ${type}::text, 'created_at', ${createdAt}::text,
                                    'site_user', ${creatorExternalId}::text, 'data', ${JSON.stringify(data)}::jsonb)
            FROM webhook_endpoints ep
           WHERE ep.site_id = ${siteId}::uuid AND ep.enabled AND ${type}::text = ANY(ep.events)
          ON CONFLICT (endpoint_id, event_id) DO NOTHING`.execute(trx),
    );
  }
}

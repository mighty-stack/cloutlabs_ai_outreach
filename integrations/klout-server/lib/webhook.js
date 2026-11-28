'use strict';
const { createHmac, timingSafeEqual } = require('node:crypto');

/**
 * Checks the engine's signature header. Header format: "t=<unix seconds>,v1=<hex HMAC-SHA256 of 't.body'>".
 * Rejects bad signatures and anything older than five minutes (replays).
 */
function verifySignature(rawBody, header, secret, { toleranceSeconds = 300, now = Date.now() } = {}) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(String(header).split(',').map((p) => p.trim().split('=')));
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || typeof v1 !== 'string') return false;
  if (Math.abs(now / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return v1.length === expected.length && timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}

/** Remembers event ids already handled, in memory. Use a Mongo-backed store (see examples) so restarts don't forget. */
function createMemoryEventStore() {
  const seen = new Set();
  return { async seen(id) { return seen.has(id); }, async mark(id) { seen.add(id); } };
}

/**
 * Express handler for the engine's webhooks. Mount it with the RAW body, before express.json():
 *   app.post('/webhooks/outreach', express.raw({ type: 'application/json' }), createWebhookHandler({ secret, onEvent }));
 * Replies 2xx fast. An event id seen before is acknowledged and skipped.
 */
function createWebhookHandler({ secret, onEvent, store = createMemoryEventStore() }) {
  if (!secret) throw new Error('createWebhookHandler needs the webhook secret');
  return async function handler(req, res) {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : typeof req.body === 'string' ? req.body : null;
    if (raw === null) return res.status(400).json({ error: 'raw_body_required' });
    if (!verifySignature(raw, req.get('x-ijobs-signature'), secret)) return res.status(401).json({ error: 'bad_signature' });
    let event;
    try { event = JSON.parse(raw); } catch { return res.status(400).json({ error: 'invalid_json' }); }
    if (!event || !event.id || !event.type) return res.status(400).json({ error: 'invalid_event' });
    try {
      if (!(await store.seen(event.id))) {
        await onEvent(event);
        await store.mark(event.id);
      }
      return res.status(200).json({ ok: true });
    } catch (err) {
      // A 5xx makes the engine retry later (30s, 1m, 2m ... for 24 hours).
      return res.status(500).json({ error: 'handler_failed' });
    }
  };
}

module.exports = { verifySignature, createWebhookHandler, createMemoryEventStore };

'use strict';
const mongoose = require('mongoose');

/**
 * Remembers webhook event ids in MongoDB so a restart never re-runs an event.
 * Usage: createWebhookHandler({ secret, onEvent, store: createMongoEventStore() })
 * The TTL index forgets ids after 30 days (the engine retries for 24 hours at most).
 */
function createMongoEventStore() {
  const Seen = mongoose.models.OutreachEventSeen || mongoose.model('OutreachEventSeen', new mongoose.Schema(
    { _id: String, at: { type: Date, default: Date.now, expires: 30 * 24 * 3600 } },
    { versionKey: false },
  ));
  return {
    seen: async (id) => !!(await Seen.exists({ _id: id })),
    mark: async (id) => { try { await Seen.create({ _id: id }); } catch (e) { if (e.code !== 11000) throw e; } },
  };
}

module.exports = { createMongoEventStore };

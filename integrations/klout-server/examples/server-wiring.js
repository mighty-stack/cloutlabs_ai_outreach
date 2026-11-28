'use strict';
/**
 * How to plug the kit into klout-server (Express). Copy the parts you need; names such as
 * `requireAuth`, `Creator` and `Payment` stand for YOUR existing middleware and models.
 *
 * Environment (klout-server .env):
 *   OUTREACH_ENGINE_URL=https://engine.cloutlabs.example      the standalone engine, no /v1
 *   OUTREACH_SITE_KEY=sk_cloutlabs_...                         issued once with: node dist/scripts/site-key.js cloutlabs
 *   OUTREACH_WEBHOOK_SECRET=whsec_...                          returned once when you register the webhook
 */
const express = require('express');
const { OutreachClient, createAgentRouter, createWebhookHandler, mapCreator } = require('..');
// const { requireAuth } = require('../middleware/auth');
// const Creator = require('../models/Creator');

const client = new OutreachClient({ baseUrl: process.env.OUTREACH_ENGINE_URL, siteKey: process.env.OUTREACH_SITE_KEY });
const toPayload = (creator) => mapCreator(creator.toObject ? creator.toObject() : creator, { profileUrlBase: 'https://www.cloutlabs.name.ng/creators' });

module.exports = function wire(app, { requireAuth, Creator, notify }) {
  // 1. Creator-facing endpoints: /api/agent/summary, /leads, /pause, /consent ...
  app.use('/api/agent', requireAuth, createAgentRouter({
    client,
    // First visit: the engine has not seen this creator yet, so sync (without consent) and retry.
    syncCreator: async (req) => client.upsertCreator(req.user.id, toPayload(await Creator.findById(req.user.id))),
  }));

  // 2. Webhooks from the engine. Raw body, mounted BEFORE any app-wide express.json().
  app.post('/webhooks/outreach', express.raw({ type: 'application/json' }), createWebhookHandler({
    secret: process.env.OUTREACH_WEBHOOK_SECRET,
    onEvent: async (event) => {
      if (event.type === 'outreach.lead_created') {
        // event.site_user is the creator's id in YOUR database.
        await notify(event.site_user, { title: 'A brand is interested in you', link: '/agent/leads' });
      }
      // 'outreach.batch_sent' is available if you want "pitched to a brand today" activity in the dashboard.
    },
  }));

  // 3. Keep the profile in sync when the creator edits it (call from your profile-update handler).
  app.locals.syncCreatorToEngine = async (creator) => client.upsertCreator(String(creator._id), toPayload(creator));
};

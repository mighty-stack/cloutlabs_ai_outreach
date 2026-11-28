'use strict';
/**
 * One-off: copy existing creators into the engine WITHOUT consent. Nobody gets any outreach until they
 * open the app and tick the consent box (which calls PUT /api/agent/consent). Their free week of full
 * access starts at that moment, so nobody loses it while they have not seen the feature.
 *
 *   OUTREACH_ENGINE_URL=... OUTREACH_SITE_KEY=... MONGODB_URI=... node scripts/backfill-creators.js [--dry-run]
 *
 * Adjust the model path below to your Creator model.
 */
const mongoose = require('mongoose');
const { OutreachClient, mapCreator } = require('..');

async function main() {
  const dry = process.argv.includes('--dry-run');
  const Creator = require(process.env.CREATOR_MODEL_PATH || '../../../models/Creator'); // edit to match klout-server
  await mongoose.connect(process.env.MONGODB_URI);
  const client = new OutreachClient({ baseUrl: process.env.OUTREACH_ENGINE_URL, siteKey: process.env.OUTREACH_SITE_KEY });
  let ok = 0; let failed = 0; let skipped = 0;
  for await (const doc of Creator.find({}).lean().cursor()) {
    const payload = mapCreator(doc, { profileUrlBase: 'https://www.cloutlabs.name.ng/creators' });
    if (!payload.name) { skipped += 1; continue; }
    if (dry) { ok += 1; continue; }
    try { await client.upsertCreator(String(doc._id), payload); ok += 1; } catch (e) { failed += 1; console.error(`creator ${doc._id}: ${e.code || e.message}`); }
    await new Promise((r) => setTimeout(r, 50)); // be gentle with the engine
  }
  console.log(`${dry ? 'Would sync' : 'Synced'} ${ok}, failed ${failed}, skipped (no name) ${skipped}.`);
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e.message); process.exit(1); });

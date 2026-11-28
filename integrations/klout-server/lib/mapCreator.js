'use strict';

const first = (doc, keys) => {
  for (const k of keys) {
    const v = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), doc);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
};

/**
 * Turns a creator document from your database into the engine's payload. Field names in your schema
 * differ from mine, so every field lists the keys to try (first match wins); edit `fields` to fit.
 * Consent is NEVER set here: it only comes from the creator ticking the box in the app.
 */
function mapCreator(doc, { profileUrlBase, fields = {} } = {}) {
  const f = {
    name: ['name', 'fullName', 'displayName', 'username'],
    niche: ['niche', 'category', 'primaryNiche'],
    secondary_niches: ['secondaryNiches', 'niches', 'tags'],
    city: ['city', 'location.city'],
    country: ['country', 'location.country'],
    followers: ['followers', 'followersCount', 'totalFollowers'],
    engagement_rate: ['engagementRate', 'engagement'],
    completed_gigs: ['completedGigs', 'gigsCompleted'],
    min_rate: ['minRate', 'startingRate', 'rate'],
    portfolio_url: ['portfolioUrl', 'portfolio'],
    clout_score: ['cloutScore', 'score'],
    ...fields,
  };
  const out = {};
  for (const [target, keys] of Object.entries(f)) {
    const v = first(doc, keys);
    if (v !== undefined) out[target] = v;
  }
  if (typeof out.followers === 'string') out.followers = Number(String(out.followers).replace(/[, ]/g, '')) || undefined;
  if (Array.isArray(out.secondary_niches)) out.secondary_niches = out.secondary_niches.map(String).slice(0, 5);
  if (out.clout_score !== undefined) out.clout_score = Math.max(0, Math.min(100, Math.round(Number(out.clout_score))));
  const id = doc._id || doc.id;
  if (profileUrlBase && id) out.profile_url = `${profileUrlBase.replace(/\/+$/, '')}/${id}`;
  for (const k of Object.keys(out)) if (out[k] === undefined || Number.isNaN(out[k])) delete out[k];
  return out;
}

module.exports = { mapCreator };

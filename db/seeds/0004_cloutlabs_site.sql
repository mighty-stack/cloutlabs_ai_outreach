-- =============================================================================
-- CloutLabs: the partner site and its outreach settings. Safe to re-run.
-- The placeholder hash below matches no key. Issue the real key (this replaces the placeholder):
--   node dist/scripts/site-key.js cloutlabs   (prints the key once and stores only its hash)
-- =============================================================================
INSERT INTO sites (slug, name, api_key_hash, free_apply_limit, allows_minors, requires_community) VALUES
  ('cloutlabs', 'CloutLabs', 'REPLACE-ME-cloutlabs-key-hash', 0, false, false)
ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO ol_settings (site_id)
SELECT id FROM sites WHERE slug = 'cloutlabs'
ON CONFLICT (site_id) DO NOTHING;

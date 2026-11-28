-- =============================================================================
-- 0009: CloutLabs AI Outreach Agent
-- New tables only (all prefixed ol_). Nothing from earlier migrations is changed.
-- Creators are not i-jobs users: the CloutLabs app (partner site) syncs them by its own id.
-- Replies and unsubscribes reuse email_suppressions; webhooks reuse webhook_endpoints/deliveries.
-- =============================================================================

CREATE TABLE ol_creators (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id              uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  external_id          text NOT NULL,                 -- the creator's id in the CloutLabs app
  name                 text NOT NULL,
  niche                text,
  secondary_niches     text[] NOT NULL DEFAULT '{}',
  city                 text,
  country              text,
  followers            integer CHECK (followers IS NULL OR followers >= 0),
  engagement_rate      numeric(5,2),
  completed_gigs       integer CHECK (completed_gigs IS NULL OR completed_gigs >= 0),
  min_rate             numeric,                       -- starting rate in naira, if the creator set one
  platforms            jsonb NOT NULL DEFAULT '[]',
  portfolio_url        text,
  profile_url          text,
  clout_score          smallint CHECK (clout_score IS NULL OR clout_score BETWEEN 0 AND 100),
  tone                 text NOT NULL DEFAULT 'friendly' CHECK (tone IN ('friendly', 'professional', 'playful')),
  consent_at           timestamptz,                   -- null = the agent does nothing for this creator
  consent_version      text,
  agent_paused         boolean NOT NULL DEFAULT false,
  free_window_ends_at  timestamptz NOT NULL,
  plan                 text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
  plan_expires_at      timestamptz,
  deleted_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, external_id)
);
CREATE INDEX ol_creators_active_idx ON ol_creators (site_id) WHERE consent_at IS NOT NULL AND NOT agent_paused AND deleted_at IS NULL;

CREATE TABLE ol_brands (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name               text NOT NULL,
  category           text,
  niches_wanted      text[] NOT NULL DEFAULT '{}',
  city               text,
  country            text,
  website            text,
  budget_max         numeric,
  source             text NOT NULL DEFAULT 'import',  -- apify, directory, self_registered, import
  last_contacted_at  timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ol_brands_site_idx ON ol_brands (site_id, last_contacted_at);

CREATE TABLE ol_contacts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  brand_id         uuid NOT NULL REFERENCES ol_brands(id) ON DELETE CASCADE,
  email            citext NOT NULL,
  email_verified   boolean NOT NULL DEFAULT false,    -- syntax and mail server (MX) checked
  source_url       text,                              -- where the address was published
  bounced_at       timestamptz,
  unsubscribed_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, email)
);
CREATE INDEX ol_contacts_brand_idx ON ol_contacts (brand_id);

CREATE TABLE ol_batches (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id              uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  brand_id             uuid NOT NULL REFERENCES ol_brands(id),
  contact_id           uuid NOT NULL REFERENCES ol_contacts(id),
  status               text NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'needs_review', 'approved', 'sending', 'sent', 'held', 'rejected', 'bounced', 'failed')),
  subject              text,
  body                 text,                          -- final text, including the disclosure and unsubscribe footer
  validation_problems  text[] NOT NULL DEFAULT '{}',
  draft_attempts       smallint NOT NULL DEFAULT 0,
  send_attempts        smallint NOT NULL DEFAULT 0,
  provider             text,
  reply_token          text NOT NULL UNIQUE,          -- replies go to pitch-<token>@<reply domain>
  scheduled_for        timestamptz,
  sent_at              timestamptz,
  provider_message_id  text,
  error                text,
  reviewed_by          text,
  reviewed_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ol_batches_status_idx ON ol_batches (status, scheduled_for);
CREATE INDEX ol_batches_brand_idx ON ol_batches (brand_id);
CREATE UNIQUE INDEX ol_batches_msg_idx ON ol_batches (provider_message_id) WHERE provider_message_id IS NOT NULL;

CREATE TABLE ol_batch_creators (
  batch_id     uuid NOT NULL REFERENCES ol_batches(id) ON DELETE CASCADE,
  creator_id   uuid NOT NULL REFERENCES ol_creators(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  match_score  smallint NOT NULL,
  PRIMARY KEY (batch_id, creator_id)
);
CREATE INDEX ol_batch_creators_creator_idx ON ol_batch_creators (creator_id);

CREATE TABLE ol_replies (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id              uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  batch_id             uuid NOT NULL REFERENCES ol_batches(id) ON DELETE CASCADE,
  from_addr            text NOT NULL,
  subject              text,
  raw_key              text,                          -- the stored raw message
  text_excerpt         text,
  label                text CHECK (label IN ('interested', 'not_now', 'question', 'unsubscribe', 'out_of_office', 'other')),
  confidence           real,
  summary              text,
  handled_by           text,                          -- rules, ai, human
  provider_message_id  text,
  received_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ol_replies_msg_idx ON ol_replies (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX ol_replies_batch_idx ON ol_replies (batch_id);

CREATE TABLE ol_leads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id       uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  creator_id    uuid NOT NULL REFERENCES ol_creators(id) ON DELETE CASCADE,
  batch_id      uuid NOT NULL REFERENCES ol_batches(id) ON DELETE CASCADE,
  reply_id      uuid REFERENCES ol_replies(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'confirmed_available', 'unlocked', 'connected', 'won', 'lost')),
  unlocked_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (creator_id, batch_id)
);
CREATE INDEX ol_leads_creator_idx ON ol_leads (creator_id, created_at DESC);

-- One row per site. Starts with the kill switch ON so nothing sends until someone turns it off.
CREATE TABLE ol_settings (
  site_id                 uuid PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  ramp_start              date,                       -- set automatically on the first real send
  kill_switch             boolean NOT NULL DEFAULT true,
  manual_review_first_n   integer NOT NULL DEFAULT 50 CHECK (manual_review_first_n >= 0),
  reviewed_count          integer NOT NULL DEFAULT 0,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- Sends, bounces and complaints per email provider per day (drives the warm-up ramp and the throttle).
CREATE TABLE ol_provider_daily (
  provider     text NOT NULL,
  day          date NOT NULL,
  daily_limit  integer NOT NULL CHECK (daily_limit >= 0),
  sent         integer NOT NULL DEFAULT 0,
  bounces      integer NOT NULL DEFAULT 0,
  complaints   integer NOT NULL DEFAULT 0,
  healthy      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (provider, day)
);

CREATE TABLE ol_audit (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id   uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL DEFAULT now(),
  actor     text NOT NULL,                            -- creator:<id>, staff:<id>, system
  action    text NOT NULL,                            -- consent_given, paused, deleted, approved, plan_changed, sent ...
  detail    jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX ol_audit_site_idx ON ol_audit (site_id, at DESC);

-- updated_at on the tables that have it.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ol_creators', 'ol_brands', 'ol_batches', 'ol_leads', 'ol_settings']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END $$;

-- Site isolation, the same rule as the other site-scoped tables: a partner request sees only its own
-- site's rows; background workers (app.role = 'engine') see everything.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ol_creators', 'ol_brands', 'ol_contacts', 'ol_batches', 'ol_batch_creators',
                           'ol_replies', 'ol_leads', 'ol_settings', 'ol_audit']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY site_isolation ON %I
                      USING (app_is_engine() OR site_id = app_site_id())
                      WITH CHECK (app_is_engine() OR site_id = app_site_id())', t);
  END LOOP;
END $$;

-- Rights for the API/worker role, if it exists (earlier migrations set default privileges too).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ijobs_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ol_creators, ol_brands, ol_contacts, ol_batches, ol_batch_creators,
      ol_replies, ol_leads, ol_settings, ol_provider_daily, ol_audit TO ijobs_app;
    GRANT USAGE, SELECT ON SEQUENCE ol_audit_id_seq TO ijobs_app;
  END IF;
END $$;

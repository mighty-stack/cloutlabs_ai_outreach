-- =============================================================================
-- 0012: Capped brand discovery and staff-reviewed contact-form outreach.
-- =============================================================================

CREATE TABLE ol_discovery_runs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id               uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  query                 text NOT NULL,
  requested_limit       integer NOT NULL CHECK (requested_limit BETWEEN 1 AND 50),
  status                text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  hunter_results        integer NOT NULL DEFAULT 0,
  apify_results         integer NOT NULL DEFAULT 0,
  brands_created        integer NOT NULL DEFAULT 0,
  contacts_added        integer NOT NULL DEFAULT 0,
  form_targets_added    integer NOT NULL DEFAULT 0,
  hunter_credits_used   numeric(10,2) NOT NULL DEFAULT 0 CHECK (hunter_credits_used >= 0),
  apify_charge_usd      numeric(10,6) NOT NULL DEFAULT 0 CHECK (apify_charge_usd >= 0),
  apify_run_id          text,
  apify_period_start    date,
  apify_reserved_usd    numeric(10,6) NOT NULL DEFAULT 0 CHECK (apify_reserved_usd >= 0),
  error                 text,
  created_by            text NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  started_at            timestamptz,
  completed_at          timestamptz
);
CREATE INDEX ol_discovery_runs_site_idx ON ol_discovery_runs (site_id, created_at DESC);

-- Apify amounts are stored in USD; Hunter usage is whole credits. Budgets are set in code:
-- Apify's paid-event budget defaults to zero and cannot exceed $5/month; Hunter is capped at 50.
CREATE TABLE ol_discovery_usage_monthly (
  provider       text NOT NULL CHECK (provider IN ('apify', 'hunter')),
  period_start   date NOT NULL,
  budget         numeric(10,6) NOT NULL CHECK (budget >= 0),
  used           numeric(10,6) NOT NULL DEFAULT 0 CHECK (used >= 0),
  reserved       numeric(10,6) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, period_start)
);

CREATE TABLE ol_form_targets (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id                  uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  brand_id                 uuid NOT NULL REFERENCES ol_brands(id) ON DELETE CASCADE,
  form_url                 text NOT NULL,
  source_url               text,
  status                   text NOT NULL DEFAULT 'needs_review'
                           CHECK (status IN ('needs_review', 'approved', 'submitting', 'submitted', 'needs_staff', 'blocked')),
  permission_confirmed    boolean NOT NULL DEFAULT false,
  permission_reviewed_by  text,
  permission_reviewed_at  timestamptz,
  last_submitted_at        timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, form_url)
);
CREATE INDEX ol_form_targets_queue_idx ON ol_form_targets (site_id, status, created_at);

CREATE TABLE ol_form_submissions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  target_id          uuid NOT NULL REFERENCES ol_form_targets(id) ON DELETE CASCADE,
  brand_id           uuid NOT NULL REFERENCES ol_brands(id) ON DELETE CASCADE,
  reply_token        text NOT NULL UNIQUE,
  message            text NOT NULL,
  status             text NOT NULL CHECK (status IN ('submitting', 'submitted', 'needs_staff', 'failed')),
  response_status    integer,
  detail             text,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  submitted_at       timestamptz
);
CREATE INDEX ol_form_submissions_site_idx ON ol_form_submissions (site_id, created_at DESC);
CREATE UNIQUE INDEX ol_form_submission_active_target_idx ON ol_form_submissions (target_id) WHERE status = 'submitting';

CREATE TABLE ol_form_submission_creators (
  submission_id  uuid NOT NULL REFERENCES ol_form_submissions(id) ON DELETE CASCADE,
  creator_id     uuid NOT NULL REFERENCES ol_creators(id) ON DELETE CASCADE,
  site_id        uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (submission_id, creator_id)
);
CREATE INDEX ol_form_submission_creators_creator_idx ON ol_form_submission_creators (creator_id);

CREATE TABLE ol_form_replies (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id             uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  submission_id       uuid NOT NULL REFERENCES ol_form_submissions(id) ON DELETE CASCADE,
  from_addr           text NOT NULL,
  subject             text,
  raw_key             text NOT NULL,
  text_excerpt        text,
  provider_message_id text,
  received_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ol_form_replies_site_idx ON ol_form_replies (site_id, received_at DESC);
CREATE UNIQUE INDEX ol_form_replies_provider_message_idx ON ol_form_replies (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

ALTER TABLE ol_discovery_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY site_isolation ON ol_discovery_runs
  USING (app_is_engine() OR site_id = app_site_id())
  WITH CHECK (app_is_engine() OR site_id = app_site_id());

ALTER TABLE ol_discovery_usage_monthly ENABLE ROW LEVEL SECURITY;
CREATE POLICY engine_only ON ol_discovery_usage_monthly
  USING (app_is_engine())
  WITH CHECK (app_is_engine());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ol_form_targets', 'ol_form_submissions', 'ol_form_submission_creators', 'ol_form_replies']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY site_isolation ON %I
                      USING (app_is_engine() OR site_id = app_site_id())
                      WITH CHECK (app_is_engine() OR site_id = app_site_id())', t);
  END LOOP;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ijobs_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ol_discovery_runs, ol_discovery_usage_monthly,
      ol_form_targets, ol_form_submissions, ol_form_submission_creators, ol_form_replies TO ijobs_app;
  END IF;
END $$;

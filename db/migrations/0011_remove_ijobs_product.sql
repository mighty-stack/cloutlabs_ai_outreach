-- Remove i-jobs product data and structures after a verified database backup.
-- Shared staff auth, site keys, AI budgets, email suppression, webhooks and
-- CloutLabs outreach data remain.

DROP VIEW IF EXISTS current_consents, community_funnel, owner_member_list, owner_balances,
  ledger_unbalanced, job_finds_public, matchable_jobs, source_health, ai_waiting;

DROP FUNCTION IF EXISTS keep_referral_credit() CASCADE;
DROP FUNCTION IF EXISTS on_community_banned() CASCADE;
DROP FUNCTION IF EXISTS log_application_status() CASCADE;
DROP FUNCTION IF EXISTS try_count_send(send_scope, text, integer, date) CASCADE;

DELETE FROM auth_codes;
DELETE FROM sessions;
DELETE FROM idempotency_keys;
DELETE FROM webhook_endpoints
 WHERE site_id IN (SELECT id FROM sites WHERE slug <> 'cloutlabs');

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_referred_by_fk;
ALTER TABLE users
  DROP COLUMN IF EXISTS phone,
  DROP COLUMN IF EXISTS phone_verified_at,
  DROP COLUMN IF EXISTS date_of_birth,
  DROP COLUMN IF EXISTS age_band,
  DROP COLUMN IF EXISTS referred_by_community_id,
  DROP COLUMN IF EXISTS referred_at,
  DROP COLUMN IF EXISTS deleted_at;

ALTER TABLE sites
  DROP COLUMN IF EXISTS free_apply_limit,
  DROP COLUMN IF EXISTS allows_minors,
  DROP COLUMN IF EXISTS requires_community,
  DROP COLUMN IF EXISTS settings;

DROP TABLE IF EXISTS
  owner_profiles,
  communities,
  community_verifications,
  community_strikes,
  community_invites,
  memberships,
  trial_claims,
  code_batches,
  access_codes,
  payments,
  payouts,
  ledger_entries,
  refunds,
  fraud_signals,
  sources,
  source_boards,
  source_runs,
  employers,
  employer_members,
  employer_integrations,
  raw_postings,
  jobs,
  job_sources,
  job_link_checks,
  job_reports,
  scam_signatures,
  moderation_items,
  profiles,
  autopilot_rules,
  trainings,
  matches,
  apply_packs,
  sending_domains,
  relay_addresses,
  applications,
  application_events,
  outcome_checkins,
  send_counters,
  email_messages,
  training_examples,
  notifications,
  faq_articles,
  support_tickets,
  support_messages,
  data_requests,
  audit_log,
  guardian_consents,
  apply_meter,
  consents,
  site_accounts,
  work_items;

DELETE FROM users
 WHERE id NOT IN (SELECT user_id FROM staff_members);

DELETE FROM sites WHERE slug <> 'cloutlabs';

DELETE FROM ai_task_budgets WHERE task NOT IN ('app_paragraph', 'reply_sort');

DROP TYPE IF EXISTS age_band, consent_purpose, guardian_status, community_status,
  billing_period, membership_status, membership_source, onboarding_step, invite_channel,
  invite_status, access_code_status, review_decision, payment_purpose, payment_status,
  ledger_account, payout_status, fraud_kind, flag_status, source_kind, source_display,
  terms_status, raw_status, location_scope, employment_type, pay_period, apply_method,
  trust_level, job_status, verification_status, moderation_subject, moderation_status,
  match_status, application_mode, application_channel, application_status, checkin_answer,
  send_scope, domain_purpose, email_direction, reply_class, notify_channel, ticket_status,
  ticket_author, data_request_type, data_request_status, work_status, work_kind;

DROP EXTENSION IF EXISTS vector;
DROP EXTENSION IF EXISTS pg_trgm;

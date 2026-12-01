import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { strict as assert } from 'node:assert'
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'

const here = dirname(fileURLToPath(import.meta.url))
const sql = (path) => readFileSync(join(here, '..', path), 'utf8')
const db = new PGlite({ extensions: { vector, citext, pg_trgm } })
let passed = 0
const results = []

async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ok  ${name}`) }
  catch (error) { results.push(`  FAIL ${name}\n       ${error.message}`); process.exitCode = 1 }
}

const one = async (query, params) => (await db.query(query, params)).rows[0]
async function rejects(query, params, pattern) {
  try {
    await db.query(query, params)
  } catch (error) {
    if (pattern && !pattern.test(error.message)) throw new Error(`wrong error: ${error.message}`)
    return
  }
  throw new Error('expected the database to refuse this, but it was accepted')
}

const files = (directory) => readdirSync(join(here, '..', directory)).filter((file) => file.endsWith('.sql')).sort()
for (const file of files('migrations')) await db.exec(sql(`migrations/${file}`))
for (const file of files('seeds')) await db.exec(sql(`seeds/${file}`))
for (const file of files('seeds')) await db.exec(sql(`seeds/${file}`))

const clout = await one(`select id from sites where slug = 'cloutlabs'`)

await test('Fresh migrations retain only the CloutLabs site and required shared tables', async () => {
  assert.equal(Number((await one(`select count(*) c from sites`)).c), 1)
  const expected = [
    'sites', 'users', 'staff_members', 'auth_codes', 'sessions', 'idempotency_keys',
    'email_suppressions', 'ai_models', 'ai_task_budgets', 'ai_usage_daily', 'ai_calls',
    'webhook_endpoints', 'webhook_deliveries', 'ol_creators', 'ol_brands', 'ol_contacts',
    'ol_batches', 'ol_batch_creators', 'ol_replies', 'ol_leads', 'ol_settings',
    'ol_provider_daily', 'ol_audit', 'ol_discovery_runs', 'ol_discovery_usage_monthly',
    'ol_form_targets', 'ol_form_submissions', 'ol_form_submission_creators', 'ol_form_replies',
  ]
  const rows = (await db.query(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)).rows
  const names = new Set(rows.map((row) => row.table_name))
  for (const table of expected) assert.ok(names.has(table), `${table} should remain`)
  const obsolete = [
    'communities', 'jobs', 'applications', 'profiles', 'matches', 'sources',
    'memberships', 'employers', 'notifications', 'support_tickets', 'work_items',
    'site_accounts', 'guardian_consents', 'data_requests',
  ]
  for (const table of obsolete) assert.ok(!names.has(table), `${table} should be removed`)
})

await test('Removed i-jobs-only fields are absent from sites and users', async () => {
  const siteColumns = new Set((await db.query(`select column_name from information_schema.columns where table_name = 'sites'`)).rows.map((row) => row.column_name))
  const userColumns = new Set((await db.query(`select column_name from information_schema.columns where table_name = 'users'`)).rows.map((row) => row.column_name))
  for (const column of ['free_apply_limit', 'allows_minors', 'requires_community', 'settings']) assert.ok(!siteColumns.has(column))
  for (const column of ['phone', 'phone_verified_at', 'date_of_birth', 'age_band', 'referred_by_community_id']) assert.ok(!userColumns.has(column))
})

await test('Repeated seeds remain safe and seed only the active AI tasks', async () => {
  assert.equal(Number((await one(`select count(*) c from sites`)).c), 1)
  const tasks = (await db.query(`select task from ai_task_budgets order by task`)).rows.map((row) => row.task)
  assert.deepEqual(tasks, ['app_paragraph', 'reply_sort'])
})

await test('AI budgets fit the selected provider limits and reserve/settle work', async () => {
  for (const row of (await db.query(`select * from ai_budget_plan_check`)).rows) {
    assert.ok(row.headroom >= 0, `${row.model_key} is over by ${-row.headroom}`)
  }
  const day = '2030-01-01'
  const model = (await one(`select ai_reserve('app_paragraph', 1400, $1::date) m`, [day])).m
  assert.equal(model, 'groq:openai/gpt-oss-120b')
  await db.query(`select ai_settle($1::date, $2, 'app_paragraph', 1400, 1000, 300)`, [day, model])
  const usage = await one(`select reserved_tokens, used_input_tokens, used_output_tokens from ai_usage_daily where day = $1 and task = 'app_paragraph'`, [day])
  assert.deepEqual([usage.reserved_tokens, usage.used_input_tokens, usage.used_output_tokens], [0, 1000, 300])
})

await test('Staff email-code session tables remain usable', async () => {
  const user = await one(`insert into users (email, full_name, email_verified_at) values ('staff@example.com', 'CloutLabs Staff', now()) returning id`)
  await db.query(`insert into staff_members (user_id, role) values ($1, 'admin')`, [user.id])
  await db.query(`insert into auth_codes (site_id, target, purpose, code_hash, expires_at) values ($1, 'staff@example.com', 'login', 'hash', now() + interval '10 minutes')`, [clout.id])
  const session = await one(`insert into sessions (user_id, site_id, refresh_hash, expires_at) values ($1, $2, 'refresh-hash', now() + interval '30 days') returning id`, [user.id, clout.id])
  assert.ok(session.id)
})

await test('Outreach defaults to the safety kill switch with no manual-review threshold', async () => {
  const settings = await one(`select kill_switch, manual_review_first_n, ramp_start from ol_settings where site_id = $1`, [clout.id])
  assert.deepEqual(settings, { kill_switch: true, manual_review_first_n: 0, ramp_start: null })
})

await test('Creator and contact uniqueness constraints protect outreach records', async () => {
  const creator = await one(`insert into ol_creators (site_id, external_id, name, free_window_ends_at) values ($1, 'creator-1', 'Creator One', now() + interval '7 days') returning id`, [clout.id])
  await rejects(`insert into ol_creators (site_id, external_id, name, free_window_ends_at) values ($1, 'creator-1', 'Duplicate', now())`, [clout.id], /unique|duplicate/i)
  const brand = await one(`insert into ol_brands (site_id, name) values ($1, 'Sample Brand') returning id`, [clout.id])
  await db.query(`insert into ol_contacts (site_id, brand_id, email) values ($1, $2, 'Hello@brand.example')`, [clout.id, brand.id])
  await rejects(`insert into ol_contacts (site_id, brand_id, email) values ($1, $2, 'hello@brand.example')`, [clout.id, brand.id], /unique|duplicate/i)
  assert.ok(creator.id)
})

await test('Form submissions and replies remain linked to the site and preserve provider deduplication', async () => {
  const creator = await one(`insert into ol_creators (site_id, external_id, name, free_window_ends_at) values ($1, 'form-creator', 'Form Creator', now() + interval '7 days') returning id`, [clout.id])
  const brand = await one(`insert into ol_brands (site_id, name, website) values ($1, 'Form Brand', 'https://form-brand.example') returning id`, [clout.id])
  const target = await one(`insert into ol_form_targets (site_id, brand_id, form_url) values ($1, $2, 'https://form-brand.example/contact') returning id`, [clout.id, brand.id])
  const submission = await one(`insert into ol_form_submissions (site_id, target_id, brand_id, reply_token, message, status, created_by)
    values ($1, $2, $3, 'form-reply-token-123', 'CloutLabs outreach', 'submitted', 'staff:test') returning id`, [clout.id, target.id, brand.id])
  await db.query(`insert into ol_form_submission_creators (submission_id, creator_id, site_id) values ($1, $2, $3)`, [submission.id, creator.id, clout.id])
  await db.query(`insert into ol_form_replies (site_id, submission_id, from_addr, raw_key, provider_message_id)
    values ($1, $2, 'brand@example.com', 'inbound/key', 'provider-message-1')`, [clout.id, submission.id])
  await rejects(`insert into ol_form_replies (site_id, submission_id, from_addr, raw_key, provider_message_id)
    values ($1, $2, 'brand@example.com', 'inbound/key-duplicate', 'provider-message-1')`, [clout.id, submission.id], /unique|duplicate/i)
  assert.equal(Number((await one(`select count(*) c from ol_form_replies where site_id = $1`, [clout.id])).c), 1)
})

await test('Webhook registration and delivery data remain site-scoped', async () => {
  const endpoint = await one(`insert into webhook_endpoints (site_id, url, secret_hash, events) values ($1, 'https://hooks.cloutlabs.example/outreach', 'hash', ARRAY['outreach.lead_created']) returning id`, [clout.id])
  const eventId = '00000000-0000-4000-8000-000000000001'
  await db.query(`insert into webhook_deliveries (endpoint_id, event, event_id, payload) values ($1, 'outreach.lead_created', $2, '{"type":"outreach.lead_created"}')`, [endpoint.id, eventId])
  await rejects(`insert into webhook_deliveries (endpoint_id, event, event_id, payload) values ($1, 'outreach.lead_created', $2, '{}')`, [endpoint.id, eventId], /unique|duplicate/i)
})

await test('Email suppressions remain case-insensitive', async () => {
  await db.query(`insert into email_suppressions (address, reason) values ('Brand@Example.com', 'complaint')`)
  await rejects(`insert into email_suppressions (address, reason) values ('brand@example.com', 'bounce')`, [], /unique|duplicate/i)
})

console.log(results.join('\n'))
console.log(`\n${passed} of ${results.length} checks passed.`)

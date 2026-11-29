#!/usr/bin/env node
/**
 * Run the CloutLabs Outreach Engine on your own computer (Windows, Mac or Linux), with one command:
 *
 *   npm run dev                 start everything (builds and sets up the first time)
 *   npm run dev -- --reset      wipe the local database first and start fresh
 *   npm run dev -- --build      rebuild the engine first (after you change code)
 *   npm run dev -- --send-on    turn the outreach kill switch OFF in the local database
 *
 * Needs: Node 22+, and Docker Desktop running (it starts PostgreSQL and Redis in containers).
 * Emails are printed in the log instead of being sent, texts are off, and payments are off.
 * Optional keys go in .dev/keys.env (never committed), for example GROQ_API_KEY=gsk_...
 *
 * Stop with Ctrl+C. The databases keep running; `docker stop cloutlabs-pg cloutlabs-redis` stops them.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.dev');
const PG = 'cloutlabs-pg';
const REDIS = 'cloutlabs-redis';
const PG_PORT = 54329;
const REDIS_PORT = 63799;
const args = new Set(process.argv.slice(2));

const say = (m) => console.log(`\n\x1b[1;32m> ${m}\x1b[0m`);
const fail = (m) => { console.error(`\n\x1b[1;31mX ${m}\x1b[0m`); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const run = (cmd, env = {}) => spawnSync(cmd, { cwd: ROOT, stdio: 'inherit', shell: true, env: { ...process.env, ...env } });

if (args.has('--help') || args.has('-h')) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('/**')[1].split('*/')[0].replace(/^ *\* ?/gm, '').trim());
  process.exit(0);
}
if (Number(process.versions.node.split('.')[0]) < 22) fail(`Node 22 or newer is needed (you have ${process.versions.node}). Install the current LTS from nodejs.org.`);
if (!existsSync(join(ROOT, 'node_modules'))) fail('Run "npm install" first (in this folder, the one that contains package.json).');
if (docker('info').status !== 0) fail('Docker is not running. Install Docker Desktop, start it, wait until it says "running", then try again.');

// ------------------------------------------------------------------ databases
say('Starting PostgreSQL and Redis (Docker)');
const names = docker('ps', '-a', '--format', '{{.Names}}').stdout.split(/\r?\n/);
const running = docker('ps', '--format', '{{.Names}}').stdout.split(/\r?\n/);
const up = (name, ...runArgs) => {
  if (running.includes(name)) return;
  const r = names.includes(name) ? docker('start', name) : docker('run', '-d', '--name', name, ...runArgs);
  if (r.status !== 0) fail(`Could not start ${name}: ${r.stderr.trim()}\n  (If a port is busy, stop whatever uses ${name === PG ? PG_PORT : REDIS_PORT}.)`);
};
up(PG, '-p', `${PG_PORT}:5432`, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'pgvector/pgvector:0.8.1-pg16');
up(REDIS, '-p', `${REDIS_PORT}:6379`, 'redis:7.4-alpine');
let ready = false;
for (let i = 0; i < 90 && !ready; i++) { ready = docker('exec', PG, 'pg_isready', '-U', 'postgres', '-q').status === 0; if (!ready) await sleep(1000); }
if (!ready) fail(`PostgreSQL did not start. See: docker logs ${PG}`);

const psql = (db, sql) => docker('exec', PG, 'psql', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-tAc', sql);
if (args.has('--reset')) {
  say('Wiping the local database');
  psql('postgres', 'DROP DATABASE IF EXISTS cloutlabs WITH (FORCE)');
  docker('exec', REDIS, 'redis-cli', 'flushall');
  rmSync(join(OUT, 'storage'), { recursive: true, force: true });
}
if (psql('postgres', "SELECT 1 FROM pg_database WHERE datname = 'cloutlabs'").stdout.trim() !== '1') {
  const r = psql('postgres', 'CREATE DATABASE cloutlabs');
  if (r.status !== 0) fail(`Could not create the database: ${r.stderr}`);
}
if (psql('postgres', "SELECT 1 FROM pg_roles WHERE rolname = 'ijobs_app'").stdout.trim() !== '1') {
  psql('postgres', "CREATE ROLE ijobs_app LOGIN PASSWORD 'app-dev-password' NOBYPASSRLS");
}

// ------------------------------------------------------------------ build and migrate
mkdirSync(join(OUT, 'storage'), { recursive: true });
if (args.has('--build') || !existsSync(join(ROOT, 'apps/engine/dist/main.js'))) {
  say('Building the engine (a minute or two)');
  if (run('npm run build -w @ijobs/engine').status !== 0) fail('The build failed. Fix the errors above (or paste them to get help), then run this again.');
}
say('Updating the database (migrations and starter data)');
const adminUrl = `postgres://postgres@127.0.0.1:${PG_PORT}/cloutlabs`;
if (run('npm run -s migrate -w @ijobs/engine -- --seed', { DATABASE_URL: adminUrl }).status !== 0) fail('The database update failed. The message above says why.');

// ------------------------------------------------------------------ secrets (made once, kept)
const secretsFile = join(OUT, 'secrets.env');
if (!existsSync(secretsFile)) {
  const hex = () => randomBytes(32).toString('hex');
  writeFileSync(secretsFile, [`JWT_SECRET=${hex()}`, `AUTH_PEPPER=${hex()}`, `UNSUBSCRIBE_SECRET=${hex()}`, `OUTREACH_DELIVERY_SECRET=${hex()}`,
    `INBOUND_EMAIL_SECRET=${hex()}`, `LOCAL_SITE_KEY=sk_cloutlabs_local_${randomBytes(16).toString('hex')}`].join('\n') + '\n');
}
const readEnv = (file) => Object.fromEntries(existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]) : []);
const secrets = readEnv(secretsFile);
const keys = readEnv(join(OUT, 'keys.env'));
// The local site key for the CloutLabs app (klout-server) to use while you test.
const keyHash = createHash('sha256').update(secrets.LOCAL_SITE_KEY).digest('hex');
psql('cloutlabs', `UPDATE sites SET api_key_hash = '${keyHash}' WHERE slug = 'cloutlabs'`);
if (args.has('--send-on')) {
  psql('cloutlabs', "UPDATE ol_settings SET kill_switch = false WHERE site_id = (SELECT id FROM sites WHERE slug = 'cloutlabs')");
  say('Outreach kill switch is now OFF (the agent may plan, draft and "send" locally; emails are printed, not sent)');
}

// ------------------------------------------------------------------ start
const { LOCAL_SITE_KEY, ...secretEnv } = secrets;
const env = {
  ...process.env, ...secretEnv, ...keys,
  NODE_ENV: 'development', PORT: '3000', LOG_LEVEL: 'info',
  DATABASE_URL: `postgres://ijobs_app:app-dev-password@127.0.0.1:${PG_PORT}/cloutlabs`,
  DATABASE_ADMIN_URL: adminUrl,
  REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}/0`,
  PUBLIC_APP_URL: 'https://www.cloutlabs.name.ng', PUBLIC_API_URL: 'http://localhost:3000',
  MAIL_DRIVER: 'console', SMS_DRIVER: 'none', PAGA_DRIVER: 'off',
  STORAGE_DRIVER: 'local', STORAGE_DIR: join(OUT, 'storage'),
  INGEST_ENABLED: 'false', IJOBS_SITE_SLUG: 'cloutlabs',
  OUTREACH_ENABLED: 'true', OUTREACH_PUBLIC_URL: 'http://localhost:3000/v1', OUTREACH_PROVIDERS: 'ses:100',
  OUTREACH_MAILING_ADDRESS: 'CloutLabs, local test address',
};

const children = [];
const start = (label, file) => {
  const child = spawn(process.execPath, [join(ROOT, 'apps/engine/dist', file)], { cwd: ROOT, env });
  const pipe = (stream, out) => { let buf = ''; stream.on('data', (d) => { buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop(); for (const l of lines) if (l.trim()) out.write(`[${label}] ${l}\n`); }); };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => { if (!stopping) { console.error(`\n[${label}] stopped (code ${code}). Scroll up for the reason.`); stop(1); } });
  children.push(child);
};
let stopping = false;
const stop = (code = 0) => { stopping = true; for (const c of children) c.kill(); setTimeout(() => process.exit(code), 300); };
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

say('Starting the engine (API and background worker)');
start('api', 'main.js');
start('worker', 'worker.js');

let ok = false;
for (let i = 0; i < 90 && !ok && !stopping; i++) {
  try { ok = (await fetch('http://localhost:3000/v1/health')).ok; } catch { /* not up yet */ }
  if (!ok) await sleep(1000);
}
if (!ok) { console.error('\nThe engine did not answer on http://localhost:3000/v1/health. The lines above show why.'); stop(1); }
else {
  console.log(`
\x1b[1;32m+ The CloutLabs Outreach Engine is running\x1b[0m

  Console:     http://localhost:3000/v1/console/   (staff sign-in: the sign-in code is printed in this terminal)
  API:         http://localhost:3000/v1        (health: /v1/health)
  Site key for klout-server while testing (local only):
               OUTREACH_ENGINE_URL=http://localhost:3000
               OUTREACH_SITE_KEY=${LOCAL_SITE_KEY}

  Try it:      curl -X PUT http://localhost:3000/v1/outreach/creators/test1 -H "x-site-key: ${LOCAL_SITE_KEY}" -H "content-type: application/json" -d "{\\"name\\":\\"Ada Obi\\",\\"niche\\":\\"food\\",\\"city\\":\\"Lagos\\"}"

  Outreach kill switch is ON (nothing is planned or sent). Turn it off locally with:  npm run dev -- --send-on
  Emails and sign-in codes are printed here. Stop with Ctrl+C.
`);
}

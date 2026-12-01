// CloutLabs Outreach Console. Plain JavaScript, no build step. Everything shown is set with textContent
// (never innerHTML), so a brand's reply text can never run code in this page.
const API = '/v1';
const KEY = 'cloutlabs-console';
let session = JSON.parse(sessionStorage.getItem(KEY) || 'null');
const saveSession = (s) => { session = s; s ? sessionStorage.setItem(KEY, JSON.stringify(s)) : sessionStorage.removeItem(KEY); };

// ---------------------------------------------------------------- tiny helpers
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
// Replace a container's children. Flattens arrays and skips empty values (replaceChildren alone would print them as text).
const rc = (el, ...nodes) => el.replaceChildren(...nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false));
const fmt = (d) => (d ? new Date(d).toLocaleString() : '-');
const pill = (text, kind = '') => h('span', { class: `pill ${kind}` }, text);
const notice = (text, kind = '') => h('div', { class: `notice ${kind}`, role: kind === 'bad' ? 'alert' : 'status' }, text);

async function refresh() {
  if (!session?.refresh_token) return false;
  const res = await fetch(`${API}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh_token }) });
  if (!res.ok) { saveSession(null); return false; }
  const s = await res.json();
  saveSession({ access_token: s.access_token, refresh_token: s.refresh_token || session.refresh_token });
  return true;
}

async function api(path, { method = 'GET', body, auth = true } = {}) {
  const go = () => fetch(API + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(auth && session ? { authorization: `Bearer ${session.access_token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let res = await go();
  if (res.status === 401 && auth && (await refresh())) res = await go();
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.detail || data?.title || `Something went wrong (${res.status})`), { status: res.status, code: data?.code });
  return data;
}

// ---------------------------------------------------------------- shell
const app = document.getElementById('app');
const NAV = [['dashboard', 'Dashboard'], ['queue', 'Review queue'], ['replies', 'Replies'], ['creators', 'Creators'], ['brands', 'Brands'], ['discovery', 'Discovery'], ['forms', 'Contact forms'], ['settings', 'Settings']];

function shell(active, content) {
  return [
    h('header', { class: 'top' }, h('div', { class: 'bar' },
      h('img', { src: '/v1/console/logo.png', alt: 'CloutLabs' }),
      h('nav', { 'aria-label': 'Main' }, NAV.map(([id, label]) => h('a', { href: `#/${id}`, 'aria-current': id === active ? 'page' : undefined }, label))),
      h('button', { class: 'btn alt', onclick: signOut }, 'Sign out'))),
    h('main', {}, content),
  ];
}
function mount(nodes) { rc(app, ...[].concat(nodes)); }

async function signOut() {
  try { await api('/auth/sessions/current', { method: 'DELETE' }); } catch { /* already gone */ }
  saveSession(null);
  render();
}

// ---------------------------------------------------------------- sign in
function loginView() {
  let target = '';
  const box = h('div');
  const showEmail = (msg, kind) => {
    const input = h('input', { type: 'email', id: 'email', autocomplete: 'email', placeholder: 'you@cloutlabs.name.ng', value: target, required: true });
    rc(box, 
      msg ? notice(msg, kind) : null,
      h('label', { for: 'email' }, 'Staff email'), input,
      h('p', {}, h('button', { class: 'btn', onclick: async (e) => {
        target = input.value.trim(); if (!target) return;
        e.target.disabled = true;
        try { await api('/auth/codes', { method: 'POST', body: { target, channel: 'email' }, auth: false }); showCode(); }
        catch (err) { showEmail(err.message, 'bad'); }
      } }, 'Send me a code')));
  };
  const showCode = () => {
    const input = h('input', { type: 'text', id: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '123456', required: true });
    rc(box, 
      notice(`We sent a 6-digit code to ${target}.`, 'ok'),
      h('label', { for: 'code' }, 'Code'), input,
      h('p', { class: 'row' },
        h('button', { class: 'btn', onclick: async (e) => {
          e.target.disabled = true;
          try {
            const s = await api('/auth/sessions', { method: 'POST', body: { target, code: input.value.trim() }, auth: false });
            saveSession({ access_token: s.access_token, refresh_token: s.refresh_token });
            location.hash = '#/dashboard'; render();
          } catch (err) { e.target.disabled = false; box.prepend(notice(err.message, 'bad')); }
        } }, 'Sign in'),
        h('button', { class: 'btn alt', onclick: () => showEmail() }, 'Use another email')));
  };
  showEmail();
  return h('div', { class: 'login' }, h('img', { src: '/v1/console/logo.png', alt: 'CloutLabs' }), h('h1', {}, 'Outreach Console'), h('p', { class: 'muted' }, 'For CloutLabs staff only.'), h('div', { class: 'card' }, box));
}

// ---------------------------------------------------------------- pages
async function dashboard() {
  const [s, st] = await Promise.all([api('/admin/outreach/settings'), api('/admin/outreach/stats')]);
  const batches = st.batches || {}; const replies = st.replies || {};
  const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return [
    h('h1', {}, 'Dashboard'),
    s.kill_switch ? notice('The kill switch is ON: nothing is being planned, written or sent. Turn it off in Settings when you are ready.', 'bad') : notice('The agent is running.', 'ok'),
    h('div', { class: 'grid' },
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Sent today'), h('div', { class: 'stat' }, `${s.sent_today} / ${s.today_cap}`), h('div', { class: 'muted' }, `Ramp week ${s.ramp_week ?? '-'} - ${String(s.cap_reason || '').replace(/_/g, ' ')}`)),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Waiting for review'), h('div', { class: 'stat' }, batches.needs_review ?? 0), h('a', { href: '#/queue' }, 'Open the queue')),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Emails sent (all time)'), h('div', { class: 'stat' }, batches.sent ?? 0), h('div', { class: 'muted' }, `${batches.bounced ?? 0} bounced`)),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Replies'), h('div', { class: 'stat' }, total(replies)), h('div', { class: 'muted' }, `${replies.interested ?? 0} interested - ${replies.other ?? 0} to read`))),
    h('div', { class: 'card' }, h('h2', {}, 'Emails by status'),
      h('div', { class: 'row' }, Object.keys(batches).length ? Object.entries(batches).map(([k, v]) => pill(`${k.replace(/_/g, ' ')}: ${v}`, k === 'failed' || k === 'bounced' ? 'bad' : k === 'held' ? 'warn' : '')) : h('span', { class: 'muted' }, 'Nothing yet.'))),
    h('div', { class: 'card' }, h('h2', {}, 'Email providers today'),
      h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Provider', 'Sent', 'Daily limit', 'Healthy'].map((t) => h('th', {}, t)))),
        h('tbody', {}, (s.providers || []).map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, p.sentToday ?? 0), h('td', {}, p.dailyLimit), h('td', {}, p.healthy === false ? pill('no', 'bad') : pill('yes', 'ok'))))))),
      (s.providers || []).length ? null : h('p', { class: 'muted' }, 'No provider is configured (see OUTREACH_PROVIDERS).')),
  ];
}

async function queue(status = 'needs_review') {
  const wrap = h('div');
  const load = async (st) => {
    rc(wrap, h('p', { class: 'loading' }, 'Loading...'));
    const { items } = await api(`/admin/outreach/queue?status=${encodeURIComponent(st)}`);
    rc(wrap, items.length ? items.map((b) => batchCard(b, () => load(st))) : h('p', { class: 'muted' }, 'Nothing here.'));
  };
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Status' });
  const drawTabs = (current) => rc(tabs, ...[['needs_review', 'Needs review'], ['held', 'Held'], ['failed', 'Failed'], ['bounced', 'Bounced']].map(([id, label]) =>
    h('button', { 'aria-pressed': String(id === current), onclick: () => { drawTabs(id); load(id).catch(showError(wrap)); } }, label)));
  drawTabs(status);
  await load(status);
  return [h('h1', {}, 'Review queue'), h('p', { class: 'muted' }, 'The first emails are read by a person before they go out. You can edit the words before approving.'), tabs, wrap];
}

function batchCard(b, reload) {
  const subject = h('input', { type: 'text', value: b.subject || '', 'aria-label': 'Subject' });
  const body = h('textarea', { 'aria-label': 'Email text' }); body.value = b.body || '';
  const msg = h('div');
  const act = (path, label) => async (e) => {
    e.target.disabled = true;
    try {
      const payload = path === 'approve' ? { subject: subject.value, body: body.value } : undefined;
      await api(`/admin/outreach/batches/${b.id}/${path}`, { method: 'POST', body: payload ?? {} });
      reload();
    } catch (err) { e.target.disabled = false; rc(msg, notice(err.message, 'bad')); }
  };
  const canAct = b.status === 'needs_review' || b.status === 'held';
  return h('div', { class: 'card' },
    h('div', { class: 'row spread' }, h('h3', {}, `${b.brand_name}`, ' ', h('span', { class: 'muted' }, [b.category, b.city].filter(Boolean).join(' - '))), pill(b.status.replace(/_/g, ' '), b.status === 'held' || b.status === 'failed' ? 'warn' : '')),
    h('div', { class: 'muted' }, `To ${b.to_email} - featuring ${(b.creators || []).join(', ') || 'no one'} - ${fmt(b.created_at)}`),
    (b.validation_problems || []).length ? h('div', { class: 'problems' }, `Checks failed: ${b.validation_problems.join('; ')}`) : null,
    b.error ? h('div', { class: 'problems' }, `Note: ${b.error}`) : null,
    b.body ? [h('label', {}, 'Subject'), subject, h('label', {}, 'Email'), body] : h('p', { class: 'muted' }, 'No draft was written for this one.'),
    msg,
    canAct ? h('div', { class: 'row mt' },
      b.body ? h('button', { class: 'btn', onclick: act('approve') }, 'Approve and send') : null,
      h('button', { class: 'btn danger', onclick: act('reject') }, 'Reject')) : null);
}

async function replies(label = 'other') {
  const wrap = h('div');
  const load = async (l) => {
    rc(wrap, h('p', { class: 'loading' }, 'Loading...'));
    const { items } = await api(`/admin/outreach/replies?label=${encodeURIComponent(l)}`);
    rc(wrap, items.length ? items.map((r) => h('div', { class: 'card' },
      h('div', { class: 'row spread' }, h('h3', {}, r.brand_name), pill(r.label || 'unsorted')),
      h('div', { class: 'muted' }, `${r.from_addr} - ${fmt(r.received_at)}`),
      r.subject ? h('div', {}, h('strong', {}, r.subject)) : null,
      r.summary ? h('div', { class: 'muted' }, `Summary: ${r.summary}`) : null,
      h('pre', { class: 'email' }, r.text_excerpt || '(no text)'))) : h('p', { class: 'muted' }, 'Nothing here.'));
  };
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Reply type' });
  const draw = (current) => rc(tabs, ...['other', 'interested', 'question', 'not_now', 'unsubscribe', 'out_of_office'].map((id) =>
    h('button', { 'aria-pressed': String(id === current), onclick: () => { draw(id); load(id).catch(showError(wrap)); } }, id.replace(/_/g, ' '))));
  draw(label); await load(label);
  return [h('h1', {}, 'Replies'), h('p', { class: 'muted' }, '"Other" are replies the rules and the AI could not label. Please read them.'), tabs, wrap];
}

async function creators() {
  const { items } = await api('/admin/outreach/creators');
  const stateKind = { active: 'ok', paused: 'warn', no_consent: '', deleted: 'bad' };
  return [h('h1', {}, 'Creators'), h('p', { class: 'muted' }, `${items.length} creators synced from the CloutLabs app.`),
    h('div', { class: 'card table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Creator', 'Niche', 'City', 'Agent', 'Access', 'Plan', 'Leads', 'Emails'].map((t) => h('th', {}, t)))),
      h('tbody', {}, items.map((c) => h('tr', {}, h('td', {}, c.name, h('div', { class: 'muted' }, c.external_id)), h('td', {}, c.niche || '-'), h('td', {}, c.city || '-'),
        h('td', {}, pill(c.agent_state.replace(/_/g, ' '), stateKind[c.agent_state])), h('td', {}, pill(c.tier.replace(/_/g, ' '), c.tier === 'locked' ? 'warn' : '')),
        h('td', {}, c.plan), h('td', {}, c.leads), h('td', {}, c.emails))))))];
}

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
export function csvToBrands(text) {
  const [head, ...rest] = parseCsv(text);
  if (!head) return { brands: [], errors: ['The box is empty.'] };
  const col = Object.fromEntries(head.map((n, i) => [n.trim().toLowerCase(), i]));
  const errors = [];
  if (col.name === undefined || col.email === undefined) return { brands: [], errors: ['The first line must include the columns "name" and "email".'] };
  const get = (r, k) => (col[k] === undefined ? '' : (r[col[k]] || '').trim());
  const byKey = new Map();
  rest.forEach((r, i) => {
    const name = get(r, 'name'); const email = get(r, 'email');
    if (!name || !email) { errors.push(`Line ${i + 2}: name and email are both needed.`); return; }
    const key = `${name.toLowerCase()}|${get(r, 'city').toLowerCase()}`;
    if (!byKey.has(key)) {
      const budget = Number(get(r, 'budget_max'));
      byKey.set(key, { name, category: get(r, 'category') || null, city: get(r, 'city') || null, country: get(r, 'country') || null, website: get(r, 'website') || null,
        niches_wanted: get(r, 'niches_wanted') ? get(r, 'niches_wanted').split(/[;|]/).map((x) => x.trim()).filter(Boolean) : undefined,
        budget_max: get(r, 'budget_max') && Number.isFinite(budget) ? budget : null, source: get(r, 'source') || 'import', contacts: [] });
    }
    byKey.get(key).contacts.push({ email, ...(get(r, 'source_url') ? { source_url: get(r, 'source_url') } : {}) });
  });
  return { brands: [...byKey.values()], errors };
}

function brands() {
  const box = h('textarea', { 'aria-label': 'Brands CSV', placeholder: 'name,category,city,country,website,email,source_url\nMama Put,food,Lagos,Nigeria,https://mamaput.example,hello@mamaput.example,https://mamaput.example/contact' });
  const out = h('div');
  const run = async (e) => {
    const { brands: list, errors } = csvToBrands(box.value);
    const problems = errors.map((x) => notice(x, 'bad'));
    rc(out, problems);
    if (!list.length) return;
    e.target.disabled = true;
    const total = { brands_created: 0, contacts_added: 0, contacts_unverified: 0, contacts_suppressed: 0, contacts_duplicate: 0 };
    try {
      for (let i = 0; i < list.length; i += 100) {
        const r = await api('/admin/outreach/brands/import', { method: 'POST', body: { brands: list.slice(i, i + 100) } });
        for (const k of Object.keys(total)) total[k] += r[k] || 0;
        rc(out, notice(`Working... ${Math.min(i + 100, list.length)} of ${list.length} brands`), problems);
      }
      rc(out, notice(`Done. ${total.brands_created} new brands, ${total.contacts_added} contacts added (${total.contacts_unverified} could not be verified and will not be used, ${total.contacts_suppressed} were already unsubscribed, ${total.contacts_duplicate} already existed).`, 'ok'), problems);
    } catch (err) { rc(out, notice(err.message, 'bad'), problems); }
    e.target.disabled = false;
  };
  return [h('h1', {}, 'Brands'),
    h('div', { class: 'card' },
      h('p', {}, 'Paste a spreadsheet saved as CSV. One line per contact. Only use email addresses a business has published for contact, and put where you found it in source_url.'),
      h('p', { class: 'muted' }, 'Columns: name and email are required. Optional: category, city, country, website, niches_wanted (separate with ;), budget_max, source_url.'),
      box, h('p', {}, h('button', { class: 'btn', onclick: run }, 'Import brands')), out)];
}

function safeLink(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:') return h('a', { href: url.toString(), target: '_blank', rel: 'noopener noreferrer' }, raw);
  } catch { /* display untrusted values as plain text */ }
  return h('span', {}, raw);
}

async function discovery() {
  const query = h('input', { type: 'text', maxlength: '160', placeholder: 'e.g. beauty brands in Nigeria', 'aria-label': 'Brand search' });
  const limit = h('input', { type: 'number', min: '1', max: '50', value: '20', 'aria-label': 'Maximum companies' });
  const output = h('div');
  const runs = h('div');
  const loadRuns = async () => {
    const { items } = await api('/admin/outreach/discovery');
    rc(runs, items.length ? items.map((r) => h('div', { class: 'card' },
      h('div', { class: 'row spread' }, h('strong', {}, r.query), pill(r.status, r.status === 'failed' ? 'bad' : r.status === 'completed' ? 'ok' : '')),
      h('div', { class: 'muted' }, `${r.hunter_results} Hunter results - ${r.brands_created} new brands - ${r.contacts_added} contacts - ${r.form_targets_added} forms`),
      h('div', { class: 'muted' }, `Hunter credits: ${r.hunter_credits_used} - Apify event charges: $${Number(r.apify_charge_usd || 0).toFixed(6)} - ${fmt(r.created_at)}`),
      r.error ? h('div', { class: 'problems' }, r.error) : null)) : h('p', { class: 'muted' }, 'No discovery runs yet.'));
  };
  const run = async (e) => {
    e.target.disabled = true;
    rc(output);
    try {
      const result = await api('/admin/outreach/discovery', { method: 'POST', body: { query: query.value.trim(), limit: Number(limit.value) } });
      rc(output, notice(`Discovery queued: ${result.id}. Refresh the run list to check progress.`, 'ok'));
      await loadRuns();
    } catch (err) { rc(output, notice(err.message, 'bad')); }
    e.target.disabled = false;
  };
  await loadRuns();
  return [h('h1', {}, 'Brand discovery'),
    h('div', { class: 'card' },
      h('p', {}, 'Search Hunter for companies, then look up only public generic email addresses found on the web. Discovery is started by staff; it does not run on a schedule.'),
      h('p', { class: 'muted' }, 'Hunter Domain Search is capped at 50 credits per calendar month. Apify website scraping is off unless a separate paid-event budget is explicitly configured; those event charges are not covered by Apify platform credits.'),
      h('label', {}, 'Search query'), query,
      h('label', {}, 'Maximum companies (1–50)'), limit,
      h('p', {}, h('button', { class: 'btn', onclick: run }, 'Start discovery')), output),
    h('h2', {}, 'Recent runs'),
    h('button', { class: 'btn alt', onclick: () => loadRuns().catch(showError(runs)) }, 'Refresh runs'), runs];
}

async function contactForms(status = 'needs_review') {
  const wrap = h('div');
  const replyWrap = h('div');
  const { items: creators } = await api('/admin/outreach/creators');
  const activeCreators = creators.filter((c) => c.agent_state === 'active');
  const load = async (current) => {
    rc(wrap, h('p', { class: 'loading' }, 'Loading...'));
    const { items } = await api(`/admin/outreach/forms?status=${encodeURIComponent(current)}`);
    rc(wrap, items.length ? items.map((form) => {
      const notes = h('div');
      const permission = h('input', { type: 'checkbox', 'aria-label': 'Confirm the site permits this outreach' });
      const creatorInputs = activeCreators.map((creator) => h('label', { class: 'row' },
        h('input', { type: 'checkbox', value: creator.external_id }),
        `${creator.name} (${creator.external_id})`));
      const message = h('textarea', { 'aria-label': 'Contact form message', placeholder: 'Write a concise partnership introduction. Identify CloutLabs and the creator(s), and include a clear way to reply.' });
      const approve = async (e) => {
        e.target.disabled = true;
        try {
          await api(`/admin/outreach/forms/${form.id}/approve`, { method: 'POST', body: { permission_confirmed: true } });
          await load(current);
        } catch (err) { e.target.disabled = false; rc(notes, notice(err.message, 'bad')); }
      };
      const submit = async (e) => {
        const selected = [...creatorInputs].filter((label) => label.querySelector('input').checked).map((label) => label.querySelector('input').value);
        if (!confirm(`Submit this message to ${form.brand_name}?`)) return;
        e.target.disabled = true;
        try {
          const result = await api(`/admin/outreach/forms/${form.id}/submit`, {
            method: 'POST',
            body: { creator_external_ids: selected, message: message.value.trim() },
          });
          rc(notes, notice(result.status === 'submitted' ? 'The form accepted the submission.' : `Saved for staff review: ${result.detail.replace(/_/g, ' ')}.`, result.status === 'submitted' ? 'ok' : 'bad'));
          await load(current);
        } catch (err) { e.target.disabled = false; rc(notes, notice(err.message, 'bad')); }
      };
      return h('div', { class: 'card' },
        h('div', { class: 'row spread' }, h('h3', {}, form.brand_name), pill(form.status, form.status === 'needs_staff' ? 'warn' : '')),
        h('p', {}, 'Website: ', safeLink(form.brand_website || '-')),
        h('p', {}, 'Form: ', safeLink(form.form_url)),
        form.source_url ? h('p', { class: 'muted' }, 'Found on: ', safeLink(form.source_url)) : null,
        form.latest_submission_detail ? h('p', { class: 'problems' }, `Previous attempt: ${form.latest_submission_detail.replace(/_/g, ' ')}${form.latest_response_status ? ` (HTTP ${form.latest_response_status})` : ''}`) : null,
        form.last_submitted_at ? h('p', { class: 'muted' }, `An external submission was already attempted at ${fmt(form.last_submitted_at)}. Do not retry automatically.`) : null,
        current === 'needs_review' || (current === 'needs_staff' && !form.last_submitted_at)
          ? h('div', {}, h('label', { class: 'row' }, permission, 'I verified that the public form and its terms permit this partnership outreach. I confirmed no login or CAPTCHA is required.'),
            h('button', { class: 'btn', onclick: (e) => permission.checked ? approve(e) : rc(notes, notice('Confirm permission after checking the site terms.', 'bad')) }, 'Approve form for one submission'))
          : null,
        current === 'approved' && !form.last_submitted_at
          ? [h('p', { class: 'muted' }, 'Select only creators with current consent. The server checks consent again immediately before posting.'),
            h('div', {}, creatorInputs),
            h('label', {}, 'Message'), message,
            h('button', { class: 'btn', onclick: submit }, 'Submit contact form')]
          : null,
        notes);
    }) : h('p', { class: 'muted' }, 'No contact forms in this queue.'));
  };
  const loadReplies = async () => {
    rc(replyWrap, h('p', { class: 'loading' }, 'Loading...'));
    const { items } = await api('/admin/outreach/form-replies');
    rc(replyWrap, items.length ? items.map((reply) => h('div', { class: 'card' },
      h('div', { class: 'row spread' }, h('h3', {}, reply.brand_name), pill('form reply')),
      h('div', { class: 'muted' }, `${reply.from_addr} - ${fmt(reply.received_at)} - on behalf of ${(reply.creators || []).join(', ') || 'creator(s)'}`),
      reply.subject ? h('div', {}, h('strong', {}, reply.subject)) : null,
      h('pre', { class: 'email' }, reply.text_excerpt || '(no text)'))) : h('p', { class: 'muted' }, 'No contact-form replies yet.'));
  };
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Contact form status' });
  const drawTabs = (current) => rc(tabs, ...[['needs_review', 'Needs review'], ['approved', 'Approved'], ['needs_staff', 'Needs staff'], ['submitted', 'Submitted'], ['blocked', 'Blocked']].map(([id, label]) =>
    h('button', { 'aria-pressed': String(id === current), onclick: () => { drawTabs(id); load(id).catch(showError(wrap)); } }, label)));
  drawTabs(status);
  await Promise.all([load(status), loadReplies()]);
  return [h('h1', {}, 'Contact forms'),
    h('p', { class: 'muted' }, 'Newly discovered forms are never submitted automatically. An admin must confirm permission for each form. Login, CAPTCHA, external form actions, unsupported required fields, and website restrictions are not bypassed; those targets are flagged for staff.'),
    tabs, wrap,
    h('div', { class: 'row spread' }, h('h2', {}, 'Replies to contact forms'), h('button', { class: 'btn alt', onclick: () => loadReplies().catch(showError(replyWrap)) }, 'Refresh replies')),
    replyWrap];
}

async function settings() {
  const s = await api('/admin/outreach/settings');
  const review = h('input', { type: 'number', min: '0', value: String(s.manual_review_first_n), 'aria-label': 'Emails to review by hand' });
  const msg = h('div');
  const save = (patch) => async (e) => {
    e.target.disabled = true;
    try { await api('/admin/outreach/settings', { method: 'PUT', body: patch() }); render(); }
    catch (err) { e.target.disabled = false; rc(msg, notice(err.message, 'bad')); }
  };
  return [h('h1', {}, 'Settings'), msg,
    h('div', { class: 'card' }, h('h2', {}, 'Kill switch'),
      h('p', {}, s.kill_switch ? 'The agent is stopped. Nothing is planned, written or sent.' : 'The agent is running.'),
      s.kill_switch
        ? h('button', { class: 'btn', onclick: () => { if (confirm('Start the agent? It will begin writing and sending emails on the warm-up schedule.')) save(() => ({ kill_switch: false }))({ target: { disabled: false } }); } }, 'Turn the agent on')
        : h('button', { class: 'btn danger', onclick: save(() => ({ kill_switch: true })) }, 'Stop everything now'),
      h('p', { class: 'muted' }, 'Only admins can change this.')),
    h('div', { class: 'card' }, h('h2', {}, 'Review by hand'),
      h('p', {}, `The first emails wait for a person. ${s.reviewed_count} reviewed so far.`),
      h('label', { for: 'n' }, 'Emails to review by hand before the rest go out automatically'),
      (() => { review.id = 'n'; return review; })(),
      h('p', {}, h('button', { class: 'btn', onclick: save(() => ({ manual_review_first_n: Math.max(0, Math.floor(Number(review.value) || 0)) })) }, 'Save')))];
}

// ---------------------------------------------------------------- router
const showError = (target) => (err) => rc(target, notice(err.message, 'bad'));
const PAGES = { dashboard, queue, replies, creators, brands, discovery, forms: contactForms, settings };

async function render() {
  if (!session) { mount(loginView()); return; }
  const id = (location.hash.replace(/^#\/?/, '') || 'dashboard').split('?')[0];
  const page = PAGES[id] ? id : 'dashboard';
  mount(shell(page, h('p', { class: 'loading' }, 'Loading...')));
  try {
    const content = await PAGES[page]();
    mount(shell(page, content));
  } catch (err) {
    if (err.status === 401) { saveSession(null); render(); return; }
    mount(shell(page, [notice(err.status === 403 ? 'This account is not CloutLabs staff. Ask an admin to add you, or sign in with another email.' : err.message, 'bad')]));
  }
}
window.addEventListener('hashchange', render);
render();

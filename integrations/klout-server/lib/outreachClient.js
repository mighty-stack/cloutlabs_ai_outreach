'use strict';

/** An error from the engine. `code` is its stable machine-readable reason (for example "locked"). */
class OutreachError extends Error {
  constructor(status, body) {
    super((body && body.title) || `Outreach engine answered HTTP ${status}`);
    this.name = 'OutreachError';
    this.status = status;
    this.code = (body && body.code) || 'engine_error';
    this.detail = (body && body.detail) || null;
  }
}

/**
 * Talks to the CloutLabs Outreach Engine from klout-server, server to server, with the site key.
 * Never call it from the browser: the key must stay on your server.
 */
class OutreachClient {
  constructor({ baseUrl, siteKey, timeoutMs = 10000, fetchImpl } = {}) {
    if (!baseUrl) throw new Error('OutreachClient needs baseUrl, for example https://engine.cloutlabs.example');
    if (!siteKey) throw new Error('OutreachClient needs siteKey');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.siteKey = siteKey;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl || globalThis.fetch;
  }

  async request(method, path, body) {
    const res = await this.fetch(`${this.baseUrl}/v1${path}`, {
      method,
      headers: { 'x-site-key': this.siteKey, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 204) return null;
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    if (!res.ok) throw new OutreachError(res.status, json);
    return json;
  }

  static id(creatorId) {
    return encodeURIComponent(String(creatorId));
  }

  /** Create or update a creator. Pass only what changed; consent and plan are accepted here (this app is the authority on both). */
  upsertCreator(creatorId, payload) { return this.request('PUT', `/outreach/creators/${OutreachClient.id(creatorId)}`, payload); }
  getCreator(creatorId) { return this.request('GET', `/outreach/creators/${OutreachClient.id(creatorId)}`); }
  summary(creatorId) { return this.request('GET', `/outreach/creators/${OutreachClient.id(creatorId)}/summary`); }
  leads(creatorId) { return this.request('GET', `/outreach/creators/${OutreachClient.id(creatorId)}/leads`); }
  lead(creatorId, leadId) { return this.request('GET', `/outreach/creators/${OutreachClient.id(creatorId)}/leads/${encodeURIComponent(leadId)}`); }
  confirmLead(creatorId, leadId) { return this.request('POST', `/outreach/creators/${OutreachClient.id(creatorId)}/leads/${encodeURIComponent(leadId)}/confirm`, {}); }
  pause(creatorId) { return this.request('POST', `/outreach/creators/${OutreachClient.id(creatorId)}/agent/pause`, {}); }
  resume(creatorId) { return this.request('POST', `/outreach/creators/${OutreachClient.id(creatorId)}/agent/resume`, {}); }
  setConsent(creatorId, given, version) { return this.request('PUT', `/outreach/creators/${OutreachClient.id(creatorId)}/consent`, { given, ...(version ? { version } : {}) }); }
  updatePreferences(creatorId, prefs) { return this.request('PATCH', `/outreach/creators/${OutreachClient.id(creatorId)}/preferences`, prefs); }
  deleteCreator(creatorId) { return this.request('DELETE', `/outreach/creators/${OutreachClient.id(creatorId)}`); }
  importBrands(brands) { return this.request('POST', '/outreach/brands/import', { brands }); }

  /** Register where the engine should post events. The secret is returned ONCE: store it as OUTREACH_WEBHOOK_SECRET. */
  registerWebhook(url, events = ['outreach.lead_created', 'outreach.batch_sent']) { return this.request('POST', '/partner/webhooks', { url, events }); }
  listWebhooks() { return this.request('GET', '/partner/webhooks'); }
}

module.exports = { OutreachClient, OutreachError };

// Steeze (React) sample: the creator's "AI Outreach" panel. Plain JavaScript, no extra libraries.
// It only talks to YOUR klout-server (/api/agent/*), never to the engine. Adapt the styling and the auth header.
import { useEffect, useState } from 'react';

const api = async (path, options = {}) => {
  const res = await fetch(`/api/agent${path}`, {
    credentials: 'include', // or add your Authorization header here
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.message || 'Something went wrong'), { status: res.status, code: body.error, upgrade: body.upgrade });
  return body;
};

export default function AgentPanel({ onUpgrade }) {
  const [summary, setSummary] = useState(null);
  const [leads, setLeads] = useState({ locked: false, leads: [] });
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const [s, l] = await Promise.all([api('/summary'), api('/leads')]);
      setSummary(s);
      setLeads(l);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => { load(); }, []);

  const act = async (fn) => {
    try { await fn(); await load(); } catch (e) { if (e.upgrade) onUpgrade?.(); else setError(e.message); }
  };

  if (!summary) return <p>{error || 'Loading...'}</p>;

  const needsConsent = summary.agent_state === 'no_consent';
  return (
    <section>
      <h2>AI Outreach</h2>

      {needsConsent && (
        <div>
          <p>
            Let CloutLabs contact businesses on your behalf using AI-assisted emails based on your profile. Emails say they are sent by
            CloutLabs on your behalf. You can pause or withdraw at any time, free.
          </p>
          <button onClick={() => act(() => api('/consent', { method: 'PUT', body: JSON.stringify({ given: true, version: 'v1' }) }))}>
            Turn on AI outreach
          </button>
        </div>
      )}

      {!needsConsent && (
        <>
          <p>
            {summary.brands_contacted} businesses contacted · {summary.replies} replies · {summary.leads} interested
            {summary.agent_state === 'paused' ? ' · paused' : ''}
          </p>

          {summary.locked && (
            <p>
              Your free week of full access has ended. We keep reaching out for you.{' '}
              <button onClick={onUpgrade}>Upgrade to reply and see who is interested</button>
            </p>
          )}

          <ul>
            {leads.leads.map((lead) => (
              <li key={lead.id}>
                {lead.masked ? `A ${lead.category || 'business'}${lead.city ? ` in ${lead.city}` : ''} is interested` : `${lead.brand_name} is interested`}
                {lead.status === 'new' && <button onClick={() => act(() => api(`/leads/${lead.id}/confirm`, { method: 'POST' }))}>I'm available</button>}
                {lead.status === 'confirmed_available' && <span> · you confirmed</span>}
              </li>
            ))}
          </ul>

          {summary.agent_state === 'active'
            ? <button onClick={() => act(() => api('/pause', { method: 'POST' }))}>Pause agent</button>
            : <button onClick={() => act(() => api('/resume', { method: 'POST' }))}>Resume agent</button>}
          <button onClick={() => act(() => api('/consent', { method: 'PUT', body: JSON.stringify({ given: false }) }))}>Withdraw consent</button>
          <button onClick={() => window.confirm('Delete your outreach data? Emails already sent cannot be recalled.') && act(() => api('/me', { method: 'DELETE' }))}>Delete my outreach data</button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

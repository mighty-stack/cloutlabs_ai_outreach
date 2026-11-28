'use strict';
const { OutreachError } = require('../lib/outreachClient');

/**
 * Express router for the creator-facing agent endpoints. Mount it behind YOUR auth middleware:
 *   app.use('/api/agent', requireAuth, createAgentRouter({ client }));
 * The creator's id comes from the logged-in user (req.user.id by default), never from the request body.
 * The engine enforces the lock rules; this router only relays and shapes errors (a locked action returns 402 with upgrade: true).
 */
function createAgentRouter({ client, express = require('express'), getCreatorId = (req) => req.user && (req.user.id || req.user._id), syncCreator } = {}) {
  if (!client) throw new Error('createAgentRouter needs an OutreachClient');
  const router = express.Router();
  router.use(express.json({ limit: '50kb' }));

  const wrap = (fn) => async (req, res) => {
    const id = getCreatorId(req);
    if (!id) return res.status(401).json({ error: 'unauthorized' });
    let failure;
    try {
      return res.json(await fn(String(id), req));
    } catch (err) {
      failure = err;
    }
    // A creator the engine has not seen yet is synced first, so the first visit just works.
    if (failure instanceof OutreachError && failure.status === 404 && failure.code === 'creator_not_found' && syncCreator) {
      try {
        await syncCreator(req);
        return res.json(await fn(String(id), req));
      } catch (err) {
        failure = err;
      }
    }
    if (failure instanceof OutreachError) {
      const locked = failure.status === 403 && failure.code === 'locked';
      return res.status(locked ? 402 : failure.status).json({ error: failure.code, upgrade: locked || undefined, message: failure.message });
    }
    return res.status(502).json({ error: 'engine_unavailable' });
  };

  router.get('/summary', wrap((id) => client.summary(id)));
  router.get('/leads', wrap((id) => client.leads(id)));
  router.get('/leads/:leadId', wrap((id, req) => client.lead(id, req.params.leadId)));
  router.post('/leads/:leadId/confirm', wrap((id, req) => client.confirmLead(id, req.params.leadId)));
  router.post('/pause', wrap((id) => client.pause(id)));
  router.post('/resume', wrap((id) => client.resume(id)));
  router.put('/consent', wrap((id, req) => client.setConsent(id, req.body && req.body.given === true, req.body && req.body.version)));
  router.patch('/preferences', wrap((id, req) => client.updatePreferences(id, req.body || {})));
  router.delete('/me', wrap(async (id) => { await client.deleteCreator(id); return { deleted: true }; }));
  return router;
}

module.exports = { createAgentRouter };

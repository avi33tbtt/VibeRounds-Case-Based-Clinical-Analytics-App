'use strict';
// Browser consent step (S34.25a2 / BL7a2, owner answer B). The AI data disclaimer is accepted in this page; the server only writes the audit row.
//   AIConsent (page) / require('./ai-consent-browser') (tests): { create, DISCLAIMER_VERSION }
//   create({ post, version? }) -> { status(), accept(), revoke(), isConsented() }
//   status() -> { disclaimerVersion, consented }          kept in memory for this page only: a reload asks again, nothing is stored in the browser
//   accept() -> status()   posts { event: 'consent', disclaimerVersion } with post(path, body) to /api/ai/audit first; if that fails it throws and nothing is accepted
//   revoke()               forgets the consent (the AI master switch was turned off)
(function (root) {
  const DISCLAIMER_VERSION = 'DISC-1';
  function create({ post, version = DISCLAIMER_VERSION } = {}) {
    if (typeof post !== 'function') throw new Error('create needs a post(path, body) function.');
    let consented = false, pending = null;
    const status = () => ({ disclaimerVersion: version, consented });
    async function accept() {
      if (consented) return status();
      if (!pending) pending = (async () => { try { await post('/api/ai/audit', { event: 'consent', disclaimerVersion: version }); consented = true; } finally { pending = null; } })();
      await pending; return status();
    }
    return { status, accept, revoke() { consented = false; }, isConsented: () => consented };
  }
  const api = { create, DISCLAIMER_VERSION };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.AIConsent = api;
})(typeof window === 'object' ? window : globalThis);

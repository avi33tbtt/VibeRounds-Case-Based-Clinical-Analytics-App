'use strict';
// Response headers and Host check (S8.15g4b, security finding 16). PROTOTYPE. Synthetic data only. Not for clinical use.
//   securityHeaders(env)  middleware, mounted FIRST in server.js createApp: Host check (421), CSP, frame protection, nosniff,
//                         Referrer-Policy, HSTS when the request came over HTTPS (X-Forwarded-Proto or a TLS socket), no X-Powered-By.
//   allowedHostList(env)  host names answered: CASE_ALLOWED_HOSTS (comma list, no ports) and RENDER_EXTERNAL_HOSTNAME plus loopback names;
//                         with none set, loopback only, except on Render (RENDER set; the public name is unknown) where null = no check.
// The pages use inline script and style, so the policy allows them ('unsafe-inline'); it still blocks other origins' scripts, framing,
// plugins and form posts elsewhere. connect-src allows http: and https: because the browser calls the person's own LLM endpoint (llm-browser.js).
// Self-test: node --test test/http-headers.test.js

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' http: https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

const allowedHostList = (env = process.env) => {
  const named = [...String(env.CASE_ALLOWED_HOSTS || '').split(','), env.RENDER_EXTERNAL_HOSTNAME || ''].map(h => h.trim().toLowerCase()).filter(Boolean);
  if (named.length) return [...new Set([...named, ...LOOPBACK])];
  return env.RENDER ? null : LOOPBACK.slice();
};
const hostOnly = h => { const m = typeof h === 'string' && /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i.exec(h.trim()); return m ? m[1].toLowerCase() : ''; };

function securityHeaders(env = process.env) {
  const list = allowedHostList(env), hosts = list && new Set(list);
  return (req, res, next) => {
    res.removeHeader('X-Powered-By');
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    if (req.headers['x-forwarded-proto'] === 'https' || (req.socket && req.socket.encrypted)) res.set('Strict-Transport-Security', 'max-age=15552000');
    if (hosts && !hosts.has(hostOnly(req.headers.host))) return res.status(421).json({ success: false, code: 'BAD_HOST', error: 'This host name is not allowed. Set CASE_ALLOWED_HOSTS.' });
    next();
  };
}

module.exports = { CSP, allowedHostList, hostOnly, securityHeaders };

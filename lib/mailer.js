'use strict';
// Sends email through Resend (resend.com). Off unless RESEND_API_KEY and MAIL_FROM are set.
function createMailer({ apiKey, from, fetchFn } = {}) {
  const enabled = Boolean(apiKey && from);
  const f = fetchFn || (typeof fetch === 'function' ? fetch : null);
  async function send({ to, subject, text, html, unsubscribeUrl }) {
    if (!enabled) throw new Error('email is not set up');
    const headers = unsubscribeUrl ? { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined;
    const r = await f('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, html, headers }),
    });
    if (!r.ok) {
      let detail = '';
      try { const j = await r.json(); detail = (j && (j.message || j.name)) || ''; } catch (e) { /* ignore */ }
      throw new Error(`email service said ${r.status}${detail ? ': ' + String(detail).slice(0, 120) : ''}`);
    }
    return true;
  }
  return { enabled, send };
}
module.exports = { createMailer };

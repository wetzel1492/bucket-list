'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const V = require('./views');
const { parseDestination, cleanName } = require('./validate');
const { canView, canEdit } = require('./rules');

const DAY = 86400000;
const SESSION_DAYS = 90;
const INVITE_DAYS = 7;
const INVITE_CAP = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');
function safeEqual(a, b) {
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
}

function createApp({ db, secret, setupCode, publicUrl, secureCookies }) {
  const PUB = path.join(__dirname, '..', 'public');
  const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const statics = new Map();
  for (const f of fs.readdirSync(PUB)) statics.set('/' + f, { body: fs.readFileSync(path.join(PUB, f)), type: TYPES[path.extname(f)] || 'application/octet-stream' });

  const hits = new Map();
  function limited(req, key, max = 10, windowMs = 15 * 60 * 1000) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const k = key + '|' + ip;
    const now = Date.now();
    const arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
    arr.push(now);
    hits.set(k, arr);
    if (hits.size > 5000) for (const [kk, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(kk);
    return arr.length > max;
  }

  const csrfFor = (tokenHash) => crypto.createHmac('sha256', secret).update('csrf|' + tokenHash).digest('hex').slice(0, 40);

  function cookieHeader(value, maxAgeSec) {
    return `bl_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureCookies ? '; Secure' : ''}`;
  }

  function baseUrl(req) {
    if (publicUrl) return publicUrl.replace(/\/$/, '');
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() === 'https' ? 'https' : 'http';
    return `${proto}://${req.headers.host}`;
  }

  function send(res, status, body, headers = {}) {
    const text = body && body.toString ? body.toString() : String(body);
    res.writeHead(status, Object.assign({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; manifest-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    }, secureCookies ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}, headers));
    res.end(text);
  }
  const redirect = (res, to, headers = {}) => { res.writeHead(303, Object.assign({ Location: to, 'Cache-Control': 'no-store' }, headers)); res.end(); };
  const notFound = (res, user, csrf) => send(res, 404, V.messagePage({ title: 'Not found', heading: 'Not found', text: 'We could not find that page.', user, active: '', link: user ? ['/list', 'Go to My list'] : null }));

  function readForm(req, limit = 65536) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        const out = {};
        for (const [k, v] of new URLSearchParams(Buffer.concat(chunks).toString('utf8'))) if (!(k in out)) out[k] = v;
        resolve(out);
      });
      req.on('error', reject);
    });
  }

  function originOk(req) {
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site' || site === 'same-site') return false;
    const o = req.headers.origin;
    if (!o) return true;
    // Some privacy settings send "null"; accept it only when the browser says the request is from this same site.
    if (o === 'null') return site === 'same-origin';
    try {
      const h = new URL(o).host;
      if (h === req.headers.host) return true;
      if (publicUrl && h === new URL(publicUrl).host) return true;
    } catch (_) { /* fall through */ }
    return false;
  }

  async function loadSession(req) {
    const m = /(?:^|;\s*)bl_session=([A-Za-z0-9_-]{20,100})/.exec(req.headers.cookie || '');
    if (!m) return null;
    const th = sha(m[1]);
    const r = await db.query(
      `SELECT s.id AS session_id, s.expires_at, u.id, u.name, u.invited_by, u.welcomed, u.last_visit_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND u.removed_at IS NULL`, [th]);
    if (!r.rows.length) return null;
    const row = r.rows[0];
    return { tokenHash: th, csrf: csrfFor(th), user: { id: row.id, name: row.name, invited_by: row.invited_by, welcomed: row.welcomed }, expires_at: row.expires_at, last_visit_at: row.last_visit_at, rawToken: m[1] };
  }

  async function startSession(t, userId) {
    const raw = token();
    await t.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval \'1 day\')', [sha(raw), userId, SESSION_DAYS]);
    return raw;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const method = req.method;

    if (method === 'GET' && p === '/health') {
      try { await db.query('SELECT 1'); return send(res, 200, 'ok', { 'Content-Type': 'text/plain' }); } catch (e) { return send(res, 503, 'db down', { 'Content-Type': 'text/plain' }); }
    }
    if (method === 'GET' && statics.has(p)) {
      const s = statics.get(p);
      res.writeHead(200, { 'Content-Type': s.type, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
      return res.end(s.body);
    }

    if (method === 'POST' && !originOk(req)) return send(res, 403, V.messagePage({ title: 'Blocked', heading: 'Request blocked', text: 'That request did not come from this site. Please go back and try again.' }));

    // ---- first-run setup ----
    if (p === '/setup') {
      const count = Number((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n);
      if (count > 0) return notFound(res, null);
      if (method === 'GET') return send(res, 200, V.setupPage({ enabled: Boolean(setupCode) }));
      if (method === 'POST') {
        if (!setupCode) return send(res, 200, V.setupPage({ enabled: false }));
        if (limited(req, 'setup')) return send(res, 429, V.setupPage({ enabled: true, error: 'Too many tries. Wait a few minutes.' }));
        const f = await readForm(req);
        const name = cleanName(f.name);
        if (!name) return send(res, 400, V.setupPage({ enabled: true, error: 'Enter your first name.' }));
        if (!f.code || !safeEqual(f.code, setupCode)) return send(res, 401, V.setupPage({ enabled: true, name, error: 'That setup code is not right.' }));
        const raw = await db.tx(async (t) => {
          await t.query('LOCK TABLE users IN EXCLUSIVE MODE');
          const n = Number((await t.query('SELECT count(*)::int AS n FROM users')).rows[0].n);
          if (n > 0) return null;
          const u = await t.query('INSERT INTO users (name) VALUES ($1) RETURNING id', [name]);
          return startSession(t, u.rows[0].id);
        });
        if (!raw) return notFound(res, null);
        return redirect(res, '/', { 'Set-Cookie': cookieHeader(raw, SESSION_DAYS * 86400) });
      }
    }

    const sess = await loadSession(req);
    const user = sess ? sess.user : null;
    const csrf = sess ? sess.csrf : '';

    // ---- joining by invite link ----
    const jm = /^\/join\/([A-Za-z0-9_-]{20,100})$/.exec(p);
    if (jm) {
      const th = sha(jm[1]);
      const inv = await db.query(
        `SELECT i.id, i.inviter_id, u.name AS inviter_name FROM invites i JOIN users u ON u.id = i.inviter_id
          WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now() AND u.removed_at IS NULL`, [th]);
      if (method === 'GET') {
        if (user) return send(res, 200, V.messagePage({ title: 'Already signed in', user, active: '', heading: `You're already in, ${user.name}`, text: 'This invite link was meant for a new member, so it was not used. It can still be passed to someone else.', link: ['/', 'Go to Home'] }));
        if (!inv.rows.length) return send(res, 200, V.invalidInvitePage());
        return send(res, 200, V.joinPage({ inviterName: inv.rows[0].inviter_name, token: jm[1] }));
      }
      if (method === 'POST') {
        if (limited(req, 'join', 20)) return send(res, 429, V.messagePage({ title: 'Slow down', heading: 'Too many tries', text: 'Please wait a few minutes and try again.' }));
        if (user) return redirect(res, '/');
        const f = await readForm(req);
        const name = cleanName(f.name);
        if (!inv.rows.length) return send(res, 200, V.invalidInvitePage());
        if (!name) return send(res, 400, V.joinPage({ inviterName: inv.rows[0].inviter_name, token: jm[1], error: 'Enter your first name.' }));
        const raw = await db.tx(async (t) => {
          const claim = await t.query(
            `UPDATE invites SET used_at = now() WHERE id = $1 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now() RETURNING inviter_id`, [inv.rows[0].id]);
          if (!claim.rows.length) return null;
          const u = await t.query('INSERT INTO users (name, invited_by) VALUES ($1, $2) RETURNING id', [name, claim.rows[0].inviter_id]);
          await t.query('UPDATE invites SET used_by = $1 WHERE id = $2', [u.rows[0].id, inv.rows[0].id]);
          return startSession(t, u.rows[0].id);
        });
        if (!raw) return send(res, 200, V.invalidInvitePage());
        return redirect(res, '/', { 'Set-Cookie': cookieHeader(raw, SESSION_DAYS * 86400) });
      }
    }

    if (!user) {
      if (method === 'GET' && p === '/') {
        const anyone = Number((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n);
        if (anyone === 0) return redirect(res, '/setup');
        return send(res, 200, V.signedOutPage());
      }
      return send(res, 401, V.signedOutPage());
    }

    // keep people signed in for 90 days from their last visit
    const headers = {};
    if (sess.expires_at.getTime() - Date.now() < (SESSION_DAYS - 1) * DAY) {
      await db.query('UPDATE sessions SET expires_at = now() + $1 * interval \'1 day\' WHERE token_hash = $2', [SESSION_DAYS, sess.tokenHash]);
      headers['Set-Cookie'] = cookieHeader(sess.rawToken, SESSION_DAYS * 86400);
    }
    if (!sess.last_visit_at || Date.now() - new Date(sess.last_visit_at).getTime() > 3600000) {
      await db.query('UPDATE users SET last_visit_at = now() WHERE id = $1', [user.id]);
    }
    const sendA = (status, body, extra) => send(res, status, body, Object.assign({}, headers, extra));
    const redirectA = (to) => redirect(res, to, headers);

    let form = null;
    if (method === 'POST') {
      form = await readForm(req);
      if (!form._csrf || !safeEqual(form._csrf, csrf)) {
        return sendA(403, V.messagePage({ title: 'Please try again', user, active: '', heading: 'That did not go through', text: 'The page was out of date. Please go back, reload it, and try again.', link: ['/', 'Go to Home'] }));
      }
    }

    // ---- home ----
    if (method === 'GET' && p === '/') {
      const inviter = user.invited_by ? (await db.query('SELECT name FROM users WHERE id = $1 AND removed_at IS NULL', [user.invited_by])).rows[0] : null;
      const n = Number((await db.query('SELECT count(*)::int AS n FROM destinations WHERE owner_id = $1', [user.id])).rows[0].n);
      if (!user.welcomed) await db.query('UPDATE users SET welcomed = true WHERE id = $1', [user.id]);
      return sendA(200, V.homePage({ user, inviterName: !user.welcomed && inviter ? inviter.name : null, count: n, csrf }));
    }

    // ---- my list ----
    if (method === 'GET' && p === '/list') {
      const filter = ['want', 'been'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
      const r = filter === 'all'
        ? await db.query('SELECT * FROM destinations WHERE owner_id = $1 ORDER BY created_at DESC', [user.id])
        : await db.query('SELECT * FROM destinations WHERE owner_id = $1 AND status = $2 ORDER BY created_at DESC', [user.id, filter]);
      return sendA(200, V.listPage({ user, items: r.rows, filter }));
    }

    // ---- add destination ----
    if (p === '/add') {
      if (method === 'GET') return sendA(200, V.formPage({ user, csrf, action: '/add', title: 'Add a destination', submitLabel: 'Add to my list', cancel: '/list' }));
      if (method === 'POST') {
        const r = parseDestination(form);
        if (!r.ok) return sendA(400, V.formPage({ user, csrf, v: Object.assign({}, form, r.values), errors: r.errors, action: '/add', title: 'Add a destination', submitLabel: 'Add to my list', cancel: '/list' }));
        const v = r.values;
        const ins = await db.query(
          `INSERT INTO destinations (owner_id, name, city, country, status, trip_type, notes, stars, days, budget_amount, cost_level, visited_on)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [user.id, v.name, v.city, v.country, v.status, v.trip_type, v.notes, v.stars, v.days, v.budget_amount, v.cost_level, v.visited_on]);
        return redirectA('/d/' + ins.rows[0].id);
      }
    }

    // ---- a destination ----
    const dm = /^\/d\/([^/]+)(?:\/(edit|delete))?$/.exec(p);
    if (dm) {
      if (!UUID.test(dm[1])) return notFound(res, user);
      const r = await db.query(
        `SELECT *, to_char(visited_on, 'YYYY-MM-DD') AS visited_on FROM destinations WHERE id = $1`, [dm[1]]);
      const d = r.rows[0];
      // Same answer whether the destination is missing or belongs to someone else.
      if (!d || !canView(user.id, d.owner_id)) return notFound(res, user);
      const action = dm[2] || '';
      if (!action && method === 'GET') return sendA(200, V.destinationPage({ user, d, csrf }));
      if (action === 'edit') {
        if (!canEdit(user.id, d.owner_id)) return notFound(res, user);
        if (method === 'GET') return sendA(200, V.formPage({ user, csrf, v: d, action: `/d/${d.id}/edit`, title: 'Edit destination', submitLabel: 'Save changes', cancel: `/d/${d.id}` }));
        if (method === 'POST') {
          const x = parseDestination(form);
          if (!x.ok) return sendA(400, V.formPage({ user, csrf, v: Object.assign({}, form, x.values), errors: x.errors, action: `/d/${d.id}/edit`, title: 'Edit destination', submitLabel: 'Save changes', cancel: `/d/${d.id}` }));
          const v = x.values;
          await db.query(
            `UPDATE destinations SET name=$1, city=$2, country=$3, status=$4, trip_type=$5, notes=$6, stars=$7, days=$8,
               budget_amount=$9, cost_level=$10, visited_on=$11, updated_at=now() WHERE id=$12 AND owner_id=$13`,
            [v.name, v.city, v.country, v.status, v.trip_type, v.notes, v.stars, v.days, v.budget_amount, v.cost_level, v.visited_on, d.id, user.id]);
          return redirectA('/d/' + d.id);
        }
      }
      if (action === 'delete') {
        if (!canEdit(user.id, d.owner_id)) return notFound(res, user);
        if (method === 'GET') return sendA(200, V.confirmDeletePage({ user, d, csrf }));
        if (method === 'POST') {
          await db.query('DELETE FROM destinations WHERE id = $1 AND owner_id = $2', [d.id, user.id]);
          return redirectA('/list');
        }
      }
    }

    // ---- people ----
    if (method === 'GET' && p === '/people') {
      const inviter = user.invited_by ? (await db.query('SELECT name FROM users WHERE id = $1 AND removed_at IS NULL', [user.invited_by])).rows[0] : null;
      const invited = (await db.query('SELECT id, name FROM users WHERE invited_by = $1 AND removed_at IS NULL ORDER BY created_at', [user.id])).rows;
      const pending = (await db.query('SELECT id, created_at, expires_at FROM invites WHERE inviter_id = $1 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now() ORDER BY created_at DESC', [user.id])).rows;
      const used = Number((await db.query('SELECT count(*)::int AS n FROM invites WHERE inviter_id = $1 AND cancelled_at IS NULL', [user.id])).rows[0].n);
      return sendA(200, V.peoplePage({ user, inviter, invited, pending, used, cap: INVITE_CAP, csrf, notice: url.searchParams.get('done') === 'removed' ? 'That person was removed.' : url.searchParams.get('done') === 'cancelled' ? 'Link cancelled.' : '', error: url.searchParams.get('e') === 'cap' ? `You have used all ${INVITE_CAP} invites.` : '' }));
    }
    if (method === 'POST' && p === '/people/invite') {
      const created = await db.tx(async (t) => {
        await t.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
        const n = Number((await t.query('SELECT count(*)::int AS n FROM invites WHERE inviter_id = $1 AND cancelled_at IS NULL', [user.id])).rows[0].n);
        if (n >= INVITE_CAP) return null;
        const raw = token();
        const r = await t.query('INSERT INTO invites (token_hash, inviter_id, expires_at) VALUES ($1, $2, now() + $3 * interval \'1 day\') RETURNING expires_at', [sha(raw), user.id, INVITE_DAYS]);
        return { raw, expires: r.rows[0].expires_at };
      });
      if (!created) return redirectA('/people?e=cap');
      const expires = new Date(created.expires).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
      return sendA(200, V.inviteCreatedPage({ user, url: `${baseUrl(req)}/join/${created.raw}`, csrf, expires }));
    }
    const cm = /^\/people\/invite\/([^/]+)\/cancel$/.exec(p);
    if (method === 'POST' && cm) {
      if (UUID.test(cm[1])) await db.query('UPDATE invites SET cancelled_at = now() WHERE id = $1 AND inviter_id = $2 AND used_at IS NULL', [cm[1], user.id]);
      return redirectA('/people?done=cancelled');
    }
    const rm = /^\/people\/remove\/([^/]+)$/.exec(p);
    if (rm) {
      if (!UUID.test(rm[1])) return notFound(res, user);
      // Only the person who invited someone can remove them.
      const person = (await db.query('SELECT id, name FROM users WHERE id = $1 AND invited_by = $2 AND removed_at IS NULL', [rm[1], user.id])).rows[0];
      if (!person) return notFound(res, user);
      if (method === 'GET') return sendA(200, V.confirmRemovePage({ user, person, csrf }));
      if (method === 'POST') {
        await db.tx(async (t) => {
          await t.query('UPDATE users SET removed_at = now() WHERE id = $1', [person.id]);
          await t.query('DELETE FROM sessions WHERE user_id = $1', [person.id]);
          await t.query('UPDATE invites SET cancelled_at = now() WHERE inviter_id = $1 AND used_at IS NULL AND cancelled_at IS NULL', [person.id]);
        });
        return redirectA('/people?done=removed');
      }
    }

    // ---- settings ----
    if (p === '/settings') {
      if (method === 'GET') return sendA(200, V.settingsPage({ user, csrf, notice: url.searchParams.get('saved') ? 'Saved.' : '' }));
      if (method === 'POST') {
        const name = cleanName(form.name);
        if (!name) return sendA(400, V.settingsPage({ user, csrf, error: 'Enter your name.' }));
        await db.query('UPDATE users SET name = $1 WHERE id = $2', [name, user.id]);
        return redirectA('/settings?saved=1');
      }
    }
    if (p === '/settings/delete') {
      if (method === 'GET') return sendA(200, V.confirmDeleteAccountPage({ user, csrf }));
      if (method === 'POST') {
        await db.query('DELETE FROM users WHERE id = $1', [user.id]);
        return redirect(res, '/', { 'Set-Cookie': cookieHeader('', 0) });
      }
    }
    if (method === 'POST' && p === '/logout') {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [sess.tokenHash]);
      return redirect(res, '/', { 'Set-Cookie': cookieHeader('', 0) });
    }

    return notFound(res, user);
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('error:', req.method, /^\/join\//.test(req.url) ? '/join/[token]' : req.url.split('?')[0], e && e.message);
      if (res.headersSent) return res.end();
      const status = e && e.status === 413 ? 413 : 500;
      send(res, status, V.messagePage({ title: 'Error', heading: 'Something went wrong', text: status === 413 ? 'That request was too large.' : 'Please try again in a moment.' }));
    });
  });
}

module.exports = { createApp, INVITE_CAP };

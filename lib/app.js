'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const V = require('./views');
const { parseDestination, cleanName } = require('./validate');
const { canView, canEdit } = require('./rules');
const { circleIds, placeholders } = require('./circle');
const photos = require('./photos');
const { createIdeas } = require('./ideas');
const { createMailer } = require('./mailer');

const DAY = 86400000;
const SESSION_DAYS = 90;
const INVITE_DAYS = 7;
const INVITE_CAP = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');
// A list's display name: the owner's name, plus their travel partner's ("Rick & Maggie").
const placeKey = (n, c, k) => [n, c, k].map((x) => String(x || '').trim().toLowerCase().replace(/\s+/g, ' ')).join('|');
const LIST_NAME = (a) => `(${a}.name || coalesce(' & ' || (SELECT pp.name FROM users pp WHERE pp.list_owner_id = ${a}.id AND pp.removed_at IS NULL LIMIT 1), ''))`;
function safeEqual(a, b) {
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
}

function createApp({ db, secret, setupCode, publicUrl, secureCookies, uploadDir, ideas = createIdeas(), mailer = createMailer(), cronSecret = '', webPhotos = { source: 'none', find: async () => [] } }) {
  const store = photos.createStore(uploadDir || '');
  const PUB = path.join(__dirname, '..', 'public');
  const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const statics = new Map();
  for (const f of fs.readdirSync(PUB)) statics.set('/' + f, { body: fs.readFileSync(path.join(PUB, f)), type: TYPES[path.extname(f)] || 'application/octet-stream' });

  // The page links to /style.css?v=<fingerprint>, so phones pick up a changed stylesheet or script immediately.
  V.setAssetVersion(crypto.createHash('sha256').update(statics.get('/style.css').body).update(statics.get('/app.js').body).digest('hex').slice(0, 10));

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
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data: blob: https://upload.wikimedia.org https://images.pexels.com; manifest-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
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

  function readRaw(req, limit) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] || 0);
      if (declared > limit) { req.resume(); return reject(Object.assign(new Error('too large'), { status: 413 })); }
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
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
      `SELECT s.id AS session_id, s.expires_at, u.id, u.name, u.invited_by, u.welcomed, u.home_tip_done, u.list_owner_id, u.email, u.weekly_email, u.last_visit_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND u.removed_at IS NULL`, [th]);
    if (!r.rows.length) return null;
    const row = r.rows[0];
    return { tokenHash: th, csrf: csrfFor(th), user: { id: row.id, name: row.name, invited_by: row.invited_by, welcomed: row.welcomed, home_tip_done: row.home_tip_done, list_owner_id: row.list_owner_id, list_id: row.list_owner_id || row.id, email: row.email, weekly_email: row.weekly_email }, expires_at: row.expires_at, last_visit_at: row.last_visit_at, rawToken: m[1] };
  }

  async function startSession(t, userId) {
    const raw = token();
    await t.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval \'1 day\')', [sha(raw), userId, SESSION_DAYS]);
    return raw;
  }

  // The group an invite offers, with the names already in it (people can say no before joining).
  async function joinGroup(inv) {
    if (!inv.group_id) return null;
    const g = (await db.query(
      `SELECT g.id, g.name FROM groups g JOIN users cu ON cu.id = g.creator_id
        WHERE g.id = $1 AND g.creator_id = $2 AND cu.removed_at IS NULL`, [inv.group_id, inv.inviter_id])).rows[0];
    if (!g) return null;
    const m = (await db.query(
      `SELECT u.name FROM group_members gm JOIN users u ON u.id = gm.user_id
        WHERE gm.group_id = $1 AND gm.status = 'active' AND u.removed_at IS NULL AND u.id <> $2 ORDER BY u.name`, [g.id, inv.inviter_id])).rows;
    return { id: g.id, name: g.name, members: m.map((x) => x.name) };
  }

  async function pendingSuggestions(userId) {
    return (await db.query(
      `SELECT s.id, s.name, s.city, s.country, s.trip_type, s.operator, s.note, s.created_at, u.name AS from_name
         FROM suggestions s JOIN users u ON u.id = s.from_user
        WHERE s.to_user = $1 AND s.status = 'pending' AND u.removed_at IS NULL ORDER BY s.created_at DESC LIMIT 20`, [userId])).rows;
  }

  // ---- travel partners: two accounts, one shared list ----
  // The person who asked becomes the list's owner; the partner's list_owner_id points at them.
  // Each destination remembers who added it (added_by), so unlinking gives everyone back their own.
  async function partnerOf(q, userId) {
    const r = await q.query(
      `SELECT p.id, p.name FROM users me JOIN users p ON (p.id = me.list_owner_id OR p.list_owner_id = me.id)
        WHERE me.id = $1 AND p.removed_at IS NULL LIMIT 1`, [userId]);
    return r.rows[0] || null;
  }
  async function hasPartner(q, userId) {
    return Boolean((await q.query('SELECT 1 FROM users WHERE (id = $1 AND list_owner_id IS NOT NULL) OR list_owner_id = $1 LIMIT 1', [userId])).rows.length);
  }
  async function partnerAsksFor(userId) {
    return (await db.query(
      `SELECT r.from_user AS id, u.name FROM partner_requests r JOIN users u ON u.id = r.from_user
        WHERE r.to_user = $1 AND u.removed_at IS NULL ORDER BY r.created_at`, [userId])).rows;
  }
  const RANK = { want: 0, going: 1, been: 2 };
  async function linkPartners(t, ownerId, joinerId) {
    await t.query('UPDATE destinations SET added_by = owner_id WHERE owner_id IN ($1, $2) AND added_by IS NULL', [ownerId, joinerId]);
    const mine = (await t.query('SELECT * FROM destinations WHERE owner_id = $1', [joinerId])).rows;
    for (const j of mine) {
      const o = (await t.query(
        `SELECT * FROM destinations WHERE owner_id = $1 AND lower(name) = lower($2) AND lower(city) = lower($3) AND lower(country) = lower($4) LIMIT 1`,
        [ownerId, j.name, j.city, j.country])).rows[0];
      if (!o) { await t.query('UPDATE destinations SET owner_id = $1 WHERE id = $2', [ownerId, j.id]); continue; }
      // Both had it: keep one. The further-along trip (Been there > Going > Want to go) wins; notes are combined.
      const best = RANK[j.status] > RANK[o.status] ? j : o;
      const notes = [o.notes, j.notes].map((x) => (x || '').trim()).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join('\n\n').slice(0, 2000);
      await t.query(
        `UPDATE destinations SET status=$1, stars=$2, days=$3, budget_amount=$4, cost_level=$5, visited_on=$6,
           trip_type=coalesce($7, trip_type), operator=coalesce($8, operator), notes=$9, also_added_by=$10, updated_at=now() WHERE id=$11`,
        [best.status, best.stars, best.days, best.budget_amount, best.cost_level, best.visited_on,
          best.trip_type, best.operator, notes, joinerId, o.id]);
      await t.query('UPDATE photos SET destination_id = $1 WHERE destination_id = $2', [o.id, j.id]);
      await t.query('UPDATE comments SET destination_id = $1 WHERE destination_id = $2', [o.id, j.id]);
      await t.query('UPDATE visits SET destination_id = $1 WHERE destination_id = $2 AND user_id NOT IN (SELECT user_id FROM visits WHERE destination_id = $1)', [o.id, j.id]);
      await t.query('UPDATE suggestions SET source_destination_id = $1 WHERE source_destination_id = $2', [o.id, j.id]);
      await t.query('DELETE FROM destinations WHERE id = $1', [j.id]);
    }
    // Partners don't rate their own shared list as visitors.
    await t.query('DELETE FROM visits v USING destinations d WHERE v.destination_id = d.id AND d.owner_id = $1 AND v.user_id IN ($1, $2)', [ownerId, joinerId]);
    await t.query('UPDATE users SET list_owner_id = $1 WHERE id = $2', [ownerId, joinerId]);
    await t.query('DELETE FROM partner_requests WHERE from_user IN ($1, $2) OR to_user IN ($1, $2)', [ownerId, joinerId]);
  }
  async function unlinkPartner(t, userId) {
    const me = (await t.query('SELECT id, list_owner_id FROM users WHERE id = $1', [userId])).rows[0];
    let ownerId, joinerId;
    if (me && me.list_owner_id) { ownerId = me.list_owner_id; joinerId = me.id; } else {
      const j = (await t.query('SELECT id FROM users WHERE list_owner_id = $1 LIMIT 1', [userId])).rows[0];
      if (!j) return false;
      ownerId = userId; joinerId = j.id;
    }
    // Each person keeps what they added. Destinations you both had before linking: each gets one.
    await t.query('UPDATE destinations SET owner_id = $1, also_added_by = NULL WHERE owner_id = $2 AND added_by = $1', [joinerId, ownerId]);
    await t.query(
      `INSERT INTO destinations (owner_id, added_by, name, city, country, status, trip_type, operator, notes, stars, days, budget_amount, cost_level, visited_on)
       SELECT $1, $1, name, city, country, status, trip_type, operator, notes, stars, days, budget_amount, cost_level, visited_on
         FROM destinations WHERE owner_id = $2 AND also_added_by = $1`, [joinerId, ownerId]);
    await t.query('UPDATE destinations SET also_added_by = NULL WHERE owner_id = $1 AND also_added_by = $2', [ownerId, joinerId]);
    await t.query('UPDATE users SET list_owner_id = NULL WHERE id = $1', [joinerId]);
    return true;
  }

  // ---- weekly email ----
  // What's new for one person since their last note (at most the last 7 days): new destinations on friends' lists,
  // and friends' comments, ratings and photos on their own list. Returns null when there is nothing to say.
  async function digestFor(u) {
    const listId = u.list_owner_id || u.id;
    const since = u.last_digest_at && new Date(u.last_digest_at) > new Date(Date.now() - 7 * 86400e3) ? u.last_digest_at : new Date(Date.now() - 7 * 86400e3);
    const circle = [...(await circleIds(db, u.id))];
    const ids = [...circle, u.id];
    const lists = [...new Set((await db.query(
      `SELECT DISTINCT coalesce(list_owner_id, id) AS l FROM users WHERE id IN (${placeholders(ids.length, 1)}) AND removed_at IS NULL`, ids)).rows.map((x) => x.l))]
      .filter((l) => l !== listId);
    const newDest = lists.length ? (await db.query(
      `SELECT d.id, d.name, d.country, d.status, d.stars, d.notes, ${LIST_NAME('o')} AS owner_name FROM destinations d JOIN users o ON o.id = d.owner_id
        WHERE d.owner_id IN (${placeholders(lists.length, 2)}) AND d.created_at > $1 ORDER BY d.created_at DESC LIMIT 12`, [since, ...lists])).rows : [];
    const visible = circle.length ? circle : ['00000000-0000-0000-0000-000000000000'];
    const comments = (await db.query(
      `SELECT d.id, d.name, a.name AS who, left(c.body, 140) AS body FROM comments c JOIN destinations d ON d.id = c.destination_id JOIN users a ON a.id = c.author_id
        WHERE d.owner_id = $1 AND c.created_at > $2 AND c.author_id IN (${placeholders(visible.length, 3)}) AND a.removed_at IS NULL
        ORDER BY c.created_at DESC LIMIT 10`, [listId, since, ...visible])).rows;
    const visits = (await db.query(
      `SELECT d.id, d.name, a.name AS who, v.stars FROM visits v JOIN destinations d ON d.id = v.destination_id JOIN users a ON a.id = v.user_id
        WHERE d.owner_id = $1 AND v.created_at > $2 AND v.user_id IN (${placeholders(visible.length, 3)}) AND a.removed_at IS NULL
        ORDER BY v.created_at DESC LIMIT 10`, [listId, since, ...visible])).rows;
    const photos = lists.length ? Number((await db.query(
      `SELECT count(*)::int AS n FROM photos p JOIN destinations d ON d.id = p.destination_id
        WHERE d.owner_id IN (${placeholders(lists.length, 2)}) AND p.created_at > $1`, [since, ...lists])).rows[0].n) : 0;
    if (!newDest.length && !comments.length && !visits.length && !photos) return null;
    return { newDest, comments, visits, photos };
  }
  async function sendWeekly(base) {
    const people = (await db.query(
      `SELECT id, name, email, email_token, list_owner_id, last_digest_at FROM users
        WHERE weekly_email AND email IS NOT NULL AND removed_at IS NULL
          AND (last_digest_at IS NULL OR last_digest_at < now() - interval '6 days')`)).rows;
    const result = { sent: 0, nothing_new: 0, failed: 0 };
    for (const u of people) {
      try {
        const d = await digestFor(u);
        if (!d) { result.nothing_new++; await db.query('UPDATE users SET last_digest_at = now() WHERE id = $1', [u.id]); continue; }
        const unsub = `${base}/email/off/${u.email_token}`;
        const m = V.weeklyEmail({ name: u.name, base, unsub, ...d });
        await mailer.send({ to: u.email, subject: m.subject, text: m.text, html: m.html, unsubscribeUrl: unsub });
        await db.query('UPDATE users SET last_digest_at = now() WHERE id = $1', [u.id]);
        result.sent++;
      } catch (e) {
        console.error('weekly email failed for one person:', e && e.message);
        result.failed++;
      }
    }
    return result;
  }

  // Photos a source made us download (Pixabay) are kept in the database; the guide keeps a small reference.
  async function keepGuidePhotos(guideId, pics) {
    await db.query('DELETE FROM guide_photos WHERE guide_id = $1', [guideId]);
    const out = [];
    for (const ph of pics) {
      if (!ph.data) { out.push(ph); continue; }
      const id = (await db.query('INSERT INTO guide_photos (guide_id, content_type, data) VALUES ($1, $2, $3) RETURNING id', [guideId, ph.type, ph.data])).rows[0].id;
      const { data, type, ...meta } = ph;
      out.push(Object.assign(meta, { thumb: '/guide-photo/' + id }));
    }
    await db.query('UPDATE guides SET photos = $2 WHERE id = $1', [guideId, JSON.stringify(out)]);
    return out;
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

    // ---- owner recovery with the setup code ----
    if (p === '/recover') {
      if (method === 'GET') return send(res, 200, V.recoverPage({ enabled: Boolean(setupCode) }));
      if (method === 'POST') {
        if (!setupCode) return send(res, 200, V.recoverPage({ enabled: false }));
        if (limited(req, 'recover')) return send(res, 429, V.recoverPage({ enabled: true, error: 'Too many tries. Wait a few minutes.' }));
        const f = await readForm(req);
        if (!f.code || !safeEqual(f.code, setupCode)) return send(res, 401, V.recoverPage({ enabled: true, error: 'That setup code is not right.' }));
        const raw = await db.tx(async (t) => {
          const o = await t.query('SELECT id FROM users WHERE removed_at IS NULL ORDER BY created_at ASC LIMIT 1');
          if (!o.rows.length) return null;
          return startSession(t, o.rows[0].id);
        });
        if (!raw) return send(res, 404, V.recoverPage({ enabled: true, error: 'There is no account to recover yet.' }));
        return redirect(res, '/', { 'Set-Cookie': cookieHeader(raw, SESSION_DAYS * 86400) });
      }
    }

    const sess = await loadSession(req);
    const user = sess ? sess.user : null;

    // ---- weekly email: started once a week by a GitHub Action that knows CRON_SECRET ----
    if (p === '/tasks/weekly-email') {
      req.resume();
      const auth = String(req.headers.authorization || '');
      const ok = cronSecret.length >= 16 && auth.length === cronSecret.length + 7 &&
        crypto.timingSafeEqual(Buffer.from(auth), Buffer.from('Bearer ' + cronSecret));
      if (method !== 'POST' || !ok) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      if (!mailer.enabled) return send(res, 200, JSON.stringify({ off: 'email is not set up' }), { 'Content-Type': 'application/json' });
      const r = await sendWeekly(baseUrl(req));
      return send(res, 200, JSON.stringify(r), { 'Content-Type': 'application/json' });
    }
    // ---- unsubscribe link in each email (opening it only shows a button, so mail scanners can't turn it off) ----
    const um = /^\/email\/off\/([A-Za-z0-9_-]{20,100})$/.exec(p);
    if (um) {
      req.resume();
      const who = (await db.query('SELECT id, name FROM users WHERE email_token = $1', [um[1]])).rows[0];
      if (!who) return send(res, 404, V.messagePage({ title: 'Not found', heading: 'Link not found', text: 'This unsubscribe link is no longer valid. You can turn the weekly email off in Profile and settings.' }));
      if (method === 'POST') {
        await db.query('UPDATE users SET weekly_email = false WHERE id = $1', [who.id]);
        return send(res, 200, V.messagePage({ title: 'Unsubscribed', heading: 'Weekly email turned off', text: `You won't get the weekly email any more, ${who.name}. You can turn it back on in Profile and settings.` }));
      }
      return send(res, 200, V.emailOffPage({ token: um[1], name: who.name }));
    }

    // ---- one-time sign-in links: put an existing account on another device ----
    // Opening the link only shows a button, so message previews can't use it up; tapping the button signs in.
    const sm = /^\/signin\/([A-Za-z0-9_-]{20,100})$/.exec(p);
    if (sm) {
      const th = sha(sm[1]);
      const link = (await db.query(
        `SELECT l.id, l.user_id, u.name FROM signin_links l JOIN users u ON u.id = l.user_id
          WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now() AND u.removed_at IS NULL`, [th])).rows[0];
      if (method === 'GET') {
        if (!link) return send(res, 200, V.invalidSigninPage());
        if (user && user.id === link.user_id) return send(res, 200, V.messagePage({ title: 'Already signed in', user, active: '', heading: `You're already signed in here, ${user.name}`, text: 'This link was not used. It is meant for your other device.', link: ['/', 'Go to Home'] }));
        return send(res, 200, V.signinPage({ token: sm[1], name: link.name, current: user ? user.name : null }));
      }
      if (method === 'POST') {
        if (limited(req, 'signin', 20)) return send(res, 429, V.messagePage({ title: 'Slow down', heading: 'Too many tries', text: 'Please wait a few minutes and try again.' }));
        req.resume();
        if (!link) return send(res, 200, V.invalidSigninPage());
        const raw = await db.tx(async (t) => {
          const claim = await t.query('UPDATE signin_links SET used_at = now() WHERE id = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id', [link.id]);
          if (!claim.rows.length) return null;
          return startSession(t, claim.rows[0].user_id);
        });
        if (!raw) return send(res, 200, V.invalidSigninPage());
        // Signing in as someone else on this device ends the session that was here.
        if (sess) await db.query('DELETE FROM sessions WHERE token_hash = $1', [sess.tokenHash]);
        return redirect(res, '/', { 'Set-Cookie': cookieHeader(raw, SESSION_DAYS * 86400) });
      }
    }
    const csrf = sess ? sess.csrf : '';

    // ---- joining by invite link ----
    const jm = /^\/join\/([A-Za-z0-9_-]{20,100})$/.exec(p);
    if (jm) {
      const th = sha(jm[1]);
      const inv = await db.query(
        `SELECT i.id, i.inviter_id, i.group_id, i.for_name, u.name AS inviter_name FROM invites i JOIN users u ON u.id = i.inviter_id
          WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now() AND u.removed_at IS NULL`, [th]);
      if (method === 'GET') {
        if (user) return send(res, 200, V.messagePage({ title: 'Already signed in', user, active: '', heading: `You're already in, ${user.name}`, text: 'This invite link was meant for a new member, so it was not used. It can still be passed to someone else.', link: ['/', 'Go to Home'] }));
        if (!inv.rows.length) return send(res, 200, V.invalidInvitePage());
        return send(res, 200, V.joinPage({ inviterName: inv.rows[0].inviter_name, token: jm[1], name: inv.rows[0].for_name || '', group: await joinGroup(inv.rows[0]) }));
      }
      if (method === 'POST') {
        if (limited(req, 'join', 20)) return send(res, 429, V.messagePage({ title: 'Slow down', heading: 'Too many tries', text: 'Please wait a few minutes and try again.' }));
        if (user) return redirect(res, '/');
        const f = await readForm(req);
        const name = cleanName(f.name);
        if (!inv.rows.length) return send(res, 200, V.invalidInvitePage());
        if (!name) return send(res, 400, V.joinPage({ inviterName: inv.rows[0].inviter_name, token: jm[1], error: 'Enter your first name.', group: await joinGroup(inv.rows[0]) }));
        const raw = await db.tx(async (t) => {
          const claim = await t.query(
            `UPDATE invites SET used_at = now() WHERE id = $1 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now() RETURNING inviter_id`, [inv.rows[0].id]);
          if (!claim.rows.length) return null;
          const u = await t.query('INSERT INTO users (name, invited_by) VALUES ($1, $2) RETURNING id', [name, claim.rows[0].inviter_id]);
          await t.query('UPDATE invites SET used_by = $1 WHERE id = $2', [u.rows[0].id, inv.rows[0].id]);
          if (inv.rows[0].group_id && f.group === 'join') {
            await t.query(
              `INSERT INTO group_members (group_id, user_id, status)
               SELECT g.id, $1, 'active' FROM groups g JOIN users cu ON cu.id = g.creator_id
                WHERE g.id = $2 AND g.creator_id = $3 AND cu.removed_at IS NULL
               ON CONFLICT DO NOTHING`, [u.rows[0].id, inv.rows[0].group_id, claim.rows[0].inviter_id]);
          }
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

    // ---- circle (computed once per request, only when needed) ----
    let circleSet = null;
    const getCircle = async () => { if (!circleSet) circleSet = await circleIds(db, user.id); return circleSet; };
    const visibleIds = async () => [...(await getCircle()), user.id];
    // The lists a person can see: their own, plus the list of everyone in their circle.
    // A travel partner's list is their shared list, so a friend of either partner sees it.
    let listSet = null;
    const getLists = async () => {
      if (!listSet) {
        const ids = await visibleIds();
        listSet = new Set((await db.query(
          `SELECT DISTINCT coalesce(list_owner_id, id) AS l FROM users WHERE id IN (${placeholders(ids.length, 1)}) AND removed_at IS NULL`, ids)).rows.map((x) => x.l));
        listSet.add(user.list_id);
      }
      return listSet;
    };
    const canSee = async (ownerId) => (await getLists()).has(ownerId);

    // ---- photos: one picture per request, sent as raw bytes by the page's script ----
    const jsonSend = (status, obj) => send(res, status, JSON.stringify(obj), Object.assign({}, headers, { 'Content-Type': 'application/json; charset=utf-8' }));
    const pm = /^\/d\/([^/]+)\/photos$/.exec(p);
    if (pm && method === 'POST') {
      if (!UUID.test(pm[1])) return jsonSend(404, { error: 'Not found.' });
      const tok = req.headers['x-csrf-token'];
      if (!tok || !safeEqual(tok, csrf)) { req.resume(); return jsonSend(403, { error: 'The page was out of date. Reload it and try again.' }); }
      if (!store.enabled) { req.resume(); return jsonSend(503, { error: 'Photos are not turned on yet.' }); }
      if (limited(req, 'photo:' + user.id, 120)) { req.resume(); return jsonSend(429, { error: 'Too many uploads. Wait a few minutes.' }); }
      const d = (await db.query('SELECT id, owner_id FROM destinations WHERE id = $1', [pm[1]])).rows[0];
      // Only the owner adds photos, and a missing destination looks the same as someone else's.
      if (!d || !canEdit(user.list_id, d.owner_id)) { req.resume(); return jsonSend(404, { error: 'Not found.' }); }
      const perDest = Number((await db.query('SELECT count(*)::int AS n FROM photos WHERE destination_id = $1', [d.id])).rows[0].n);
      if (perDest >= photos.PER_DESTINATION) { req.resume(); return jsonSend(409, { error: `A destination can hold ${photos.PER_DESTINATION} photos.` }); }
      const perUser = Number((await db.query('SELECT count(*)::int AS n FROM photos WHERE uploader_id = $1', [user.id])).rows[0].n);
      if (perUser >= photos.PER_PERSON) { req.resume(); return jsonSend(409, { error: 'You have reached the photo limit.' }); }
      let buf;
      try { buf = await readRaw(req, photos.MAX_BYTES); } catch (e) { return jsonSend(413, { error: 'That photo is too large.' }); }
      const type = photos.detectType(buf);
      if (!type) return jsonSend(415, { error: 'That file is not a JPEG, PNG or WebP picture.' });
      const file = await store.save(buf, type);
      await db.query('INSERT INTO photos (destination_id, uploader_id, file, content_type, bytes) VALUES ($1,$2,$3,$4,$5)', [d.id, user.id, file, type, buf.length]);
      return jsonSend(201, { ok: true });
    }
    const pvm = /^\/photo\/([^/]+)\/view$/.exec(p);
    if (pvm && method === 'GET') {
      if (!UUID.test(pvm[1]) || !store.enabled) return notFound(res, user);
      const ph = (await db.query('SELECT p.id, d.id AS dest_id, d.name, d.owner_id FROM photos p JOIN destinations d ON d.id = p.destination_id WHERE p.id = $1', [pvm[1]])).rows[0];
      if (!ph || !(await canSee(ph.owner_id))) return notFound(res, user);
      const all = (await db.query('SELECT id FROM photos WHERE destination_id = $1 ORDER BY created_at', [ph.dest_id])).rows.map((x) => x.id);
      const i = all.indexOf(ph.id);
      return sendA(200, V.photoViewerPage({ user, ph, mine: ph.owner_id === user.list_id, index: i + 1, total: all.length, prev: i > 0 ? all[i - 1] : null, next: i < all.length - 1 ? all[i + 1] : null }));
    }
    const gpm = /^\/guide-photo\/([0-9a-f-]{36})$/.exec(p);
    if (gpm && method === 'GET') {
      const gp = (await db.query('SELECT content_type, data FROM guide_photos WHERE id = $1', [gpm[1]])).rows[0];
      if (!gp) return notFound(res, user);
      const data = Buffer.from(gp.data);
      res.writeHead(200, Object.assign({
        'Content-Type': gp.content_type, 'Content-Length': data.length,
        'Cache-Control': 'private, max-age=604800, immutable', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin',
      }, headers));
      return res.end(data);
    }
    const phm = /^\/photo\/([^/]+)$/.exec(p);
    if (phm && method === 'GET') {
      if (!UUID.test(phm[1]) || !store.enabled) return notFound(res, user);
      const ph = (await db.query('SELECT p.file, p.content_type, d.owner_id FROM photos p JOIN destinations d ON d.id = p.destination_id WHERE p.id = $1', [phm[1]])).rows[0];
      if (!ph || !(await canSee(ph.owner_id))) return notFound(res, user);
      const data = await store.read(ph.file);
      if (!data) return notFound(res, user);
      res.writeHead(200, Object.assign({
        'Content-Type': ph.content_type, 'Content-Length': data.length,
        'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin',
      }, headers));
      return res.end(data);
    }

    let form = null;
    if (method === 'POST') {
      form = await readForm(req);
      if (!form._csrf || !safeEqual(form._csrf, csrf)) {
        return sendA(403, V.messagePage({ title: 'Please try again', user, active: '', heading: 'That did not go through', text: 'The page was out of date. Please go back, reload it, and try again.', link: ['/', 'Go to Home'] }));
      }
    }

    // ---- "Put the app on your Home Screen" card: hidden for good once dismissed or opened from the Home Screen ----
    if (method === 'POST' && p === '/home-tip/done') {
      await db.query('UPDATE users SET home_tip_done = true WHERE id = $1', [user.id]);
      return redirectA('/');
    }

    // ---- home ----
    if (method === 'GET' && p === '/') {
      const inviter = user.invited_by ? (await db.query('SELECT name FROM users WHERE id = $1 AND removed_at IS NULL', [user.invited_by])).rows[0] : null;
      const n = Number((await db.query('SELECT count(*)::int AS n FROM destinations WHERE owner_id = $1', [user.list_id])).rows[0].n);
      if (!user.welcomed) await db.query('UPDATE users SET welcomed = true WHERE id = $1', [user.id]);
      // A trip photo from your list or your circle's lists, a different one each day.
      let hero = null;
      if (store.enabled) {
        const ids = [...(await getLists())];
        hero = (await db.query(
          `SELECT p.id AS photo_id, d.id AS dest_id, d.name, d.owner_id, ${LIST_NAME('u')} AS owner_name
             FROM photos p JOIN destinations d ON d.id = p.destination_id JOIN users u ON u.id = d.owner_id
            WHERE d.owner_id IN (${placeholders(ids.length, 1)}) AND u.removed_at IS NULL
            ORDER BY md5(p.id::text || current_date::text) LIMIT 1`, ids)).rows[0] || null;
        if (hero) hero.mine = hero.owner_id === user.list_id;
      }
      return sendA(200, V.homePage({ user, emailOn: mailer.enabled, emailNotice: { on: 'You’re signed up for the weekly email. Change it anytime in Profile and settings.', bad: 'Please enter a full email address, like name@example.com.' }[url.searchParams.get('email')] || '', showHomeTip: !user.home_tip_done, inviterName: !user.welcomed && inviter ? inviter.name : null, count: n, csrf, suggestions: await pendingSuggestions(user.id), hero, partnerAsks: await partnerAsksFor(user.id) }));
    }

    // ---- my list ----
    if (method === 'GET' && p === '/list') {
      const filter = ['want', 'going', 'been'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
      const r = filter === 'all'
        ? await db.query('SELECT d.*, to_char(d.visited_on, \'YYYY-MM-DD\') AS visited_on, (SELECT p.id FROM photos p WHERE p.destination_id = d.id ORDER BY p.created_at LIMIT 1) AS cover FROM destinations d WHERE d.owner_id = $1 ORDER BY d.created_at DESC', [user.list_id])
        : await db.query('SELECT d.*, to_char(d.visited_on, \'YYYY-MM-DD\') AS visited_on, (SELECT p.id FROM photos p WHERE p.destination_id = d.id ORDER BY p.created_at LIMIT 1) AS cover FROM destinations d WHERE d.owner_id = $1 AND d.status = $2 ORDER BY d.created_at DESC', [user.list_id, filter]);
      return sendA(200, V.listPage({ user, items: r.rows, filter,
        partnerName: user.list_owner_id || (await hasPartner(db, user.id)) ? ((await partnerOf(db, user.id)) || {}).name : null,
        listName: (await db.query(`SELECT ${LIST_NAME('u')} AS n FROM users u WHERE u.id = $1`, [user.list_id])).rows[0].n }));
    }

    // ---- add destination ----
    if (p === '/add') {
      if (method === 'GET') return sendA(200, V.formPage({ user, csrf, action: '/add', title: 'Add a destination', submitLabel: 'Add to my list', cancel: '/list' }));
      if (method === 'POST') {
        const r = parseDestination(form);
        if (!r.ok) return sendA(400, V.formPage({ user, csrf, v: Object.assign({}, form, r.values), errors: r.errors, action: '/add', title: 'Add a destination', submitLabel: 'Add to my list', cancel: '/list' }));
        const v = r.values;
        const ins = await db.query(
          `INSERT INTO destinations (owner_id, name, city, country, status, trip_type, operator, notes, stars, days, budget_amount, cost_level, visited_on, added_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [user.list_id, v.name, v.city, v.country, v.status, v.trip_type, v.operator, v.notes, v.stars, v.days, v.budget_amount, v.cost_level, v.visited_on, user.id]);
        return redirectA('/d/' + ins.rows[0].id);
      }
    }

    // ---- a destination ----
    const dcm = /^\/d\/([^/]+)\/comment\/([^/]+)\/delete$/.exec(p);
    const dpm = /^\/d\/([^/]+)\/photos\/([^/]+)\/delete$/.exec(p);
    const dm = /^\/d\/([^/]+)(?:\/(edit|delete|comment|been|unbeen|add-to-mine|suggest))?$/.exec(p) || (dcm ? [p, dcm[1], 'comment-delete'] : null) || (dpm ? [p, dpm[1], 'photo-delete'] : null);
    if (dm) {
      if (!UUID.test(dm[1])) return notFound(res, user);
      const r = await db.query(
        `SELECT *, to_char(visited_on, 'YYYY-MM-DD') AS visited_on FROM destinations WHERE id = $1`, [dm[1]]);
      const d = r.rows[0];
      // Same answer whether the destination is missing or belongs to someone outside your circle.
      if (!d || !(await canSee(d.owner_id))) return notFound(res, user);
      const isOwner = canEdit(user.list_id, d.owner_id);
      const action = dm[2] || '';
      if (!action && method === 'GET') {
        const ids = await visibleIds();
        const ph = placeholders(ids.length, 2);
        const owner = (await db.query(`SELECT u.id, ${LIST_NAME('u')} AS name FROM users u WHERE u.id = $1`, [d.owner_id])).rows[0];
        const comments = (await db.query(
          `SELECT c.id, c.body, c.created_at, c.author_id, u.name AS author_name FROM comments c JOIN users u ON u.id = c.author_id
            WHERE c.destination_id = $1 AND c.author_id IN (${ph}) ORDER BY c.created_at`, [d.id, ...ids])).rows;
        const visits = (await db.query(
          `SELECT v.*, u.name FROM visits v JOIN users u ON u.id = v.user_id
            WHERE v.destination_id = $1 AND v.user_id IN (${ph}) ORDER BY v.created_at`, [d.id, ...ids])).rows;
        const myVisit = visits.find((v) => v.user_id === user.id) || null;
        const shownVisits = visits.filter((v) => v.user_id !== user.id || true);
        let onMine = null;
        if (!isOwner) {
          const m = await db.query(
            `SELECT id FROM destinations WHERE owner_id = $1 AND lower(name) = lower($2) AND lower(city) = lower($3) AND lower(country) = lower($4) LIMIT 1`,
            [user.list_id, d.name, d.city, d.country]);
          onMine = m.rows[0] ? m.rows[0].id : null;
        }
        const pics = (await db.query('SELECT id FROM photos WHERE destination_id = $1 ORDER BY created_at', [d.id])).rows;
        const guide = (await db.query('SELECT id FROM guides WHERE place_key = $1', [placeKey(d.name, d.city, d.country)])).rows[0];
        return sendA(200, V.destinationPage({ user, d, owner, isOwner, comments, visits: shownVisits, myVisit, onMine, csrf, photos: pics, photosOn: store.enabled, photoLimit: photos.PER_DESTINATION, guideId: guide ? guide.id : null, guideOn: ideas.enabled }));
      }
      if (action === 'comment' && method === 'POST') {
        const body = String(form.body || '').replace(/\r\n/g, '\n').trim();
        if (!body || body.length > 1000) return redirectA('/d/' + d.id + '#comments');
        await db.query('INSERT INTO comments (destination_id, author_id, body) VALUES ($1, $2, $3)', [d.id, user.id, body]);
        return redirectA('/d/' + d.id + '#comments');
      }
      if (action === 'comment-delete' && method === 'POST') {
        if (!UUID.test(dcm[2])) return notFound(res, user);
        // The list's owner can delete any comment on it; everyone else only their own.
        await db.query('DELETE FROM comments WHERE id = $1 AND destination_id = $2 AND (author_id = $3 OR $4)', [dcm[2], d.id, user.id, isOwner]);
        return redirectA('/d/' + d.id + '#comments');
      }
      if (action === 'been' && method === 'POST') {
        if (isOwner) return notFound(res, user);
        const errors = {};
        const stars = Number(form.stars);
        if (!Number.isInteger(stars) || stars < 1 || stars > 5) return redirectA('/d/' + d.id);
        const cl = form.cost_level ? Number(form.cost_level) : null;
        const costLevel = Number.isInteger(cl) && cl >= 1 && cl <= 5 ? cl : null;
        const bs = String(form.budget_amount || '').replace(/[$,\s]/g, '');
        const budget = /^\d{1,9}$/.test(bs) ? Number(bs) : null;
        const comment = String(form.comment || '').trim().slice(0, 500);
        await db.query(
          `INSERT INTO visits (destination_id, user_id, stars, cost_level, budget_amount, comment) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (destination_id, user_id) DO UPDATE SET stars = EXCLUDED.stars, cost_level = EXCLUDED.cost_level,
             budget_amount = EXCLUDED.budget_amount, comment = EXCLUDED.comment`,
          [d.id, user.id, stars, costLevel, budget, comment]);
        return redirectA('/d/' + d.id);
      }
      if (action === 'unbeen' && method === 'POST') {
        await db.query('DELETE FROM visits WHERE destination_id = $1 AND user_id = $2', [d.id, user.id]);
        return redirectA('/d/' + d.id);
      }
      if (action === 'add-to-mine' && method === 'POST') {
        if (isOwner) return redirectA('/d/' + d.id);
        const ex = await db.query(
          `SELECT id FROM destinations WHERE owner_id = $1 AND lower(name) = lower($2) AND lower(city) = lower($3) AND lower(country) = lower($4) LIMIT 1`,
          [user.list_id, d.name, d.city, d.country]);
        if (ex.rows[0]) return redirectA('/d/' + ex.rows[0].id);
        // Copies only the name, place and trip type, as "Want to go". Notes and ratings stay with their author.
        const ins = await db.query(
          `INSERT INTO destinations (owner_id, name, city, country, status, trip_type, operator, notes, added_by) VALUES ($1,$2,$3,$4,'want',$5,$6,'',$7) RETURNING id`,
          [user.list_id, d.name, d.city, d.country, d.trip_type, d.operator, user.id]);
        return redirectA('/d/' + ins.rows[0].id);
      }
      if (action === 'photo-delete' && method === 'POST') {
        if (!isOwner || !UUID.test(dpm[2])) return notFound(res, user);
        const gone = await db.query('DELETE FROM photos WHERE id = $1 AND destination_id = $2 RETURNING file', [dpm[2], d.id]);
        await store.remove(gone.rows.map((x) => x.file));
        return redirectA('/d/' + d.id + '#photos');
      }
      if (action === 'suggest') {
        const circle = await getCircle();
        const mineRow = isOwner ? d : null;
        const pool = [...circle].filter((id) => id !== d.owner_id);
        let people = [];
        if (pool.length) {
          people = (await db.query(
            `SELECT u.id, u.name,
                    EXISTS (SELECT 1 FROM destinations x WHERE x.owner_id = coalesce(u.list_owner_id, u.id) AND lower(x.name) = lower($1) AND lower(x.city) = lower($2) AND lower(x.country) = lower($3)) AS has_it
               FROM users u WHERE u.id IN (${placeholders(pool.length, 4)}) AND coalesce(u.list_owner_id, u.id) <> $${pool.length + 4} ORDER BY u.name`, [d.name, d.city, d.country, ...pool, d.owner_id])).rows;
        }
        if (method === 'GET') return sendA(200, V.suggestPage({ user, d, people, csrf }));
        if (method === 'POST') {
          const to = people.find((x) => x.id === form.to);
          if (!to) return sendA(400, V.suggestPage({ user, d, people, csrf, error: 'Pick someone from the list.' }));
          if (to.has_it) return sendA(200, V.suggestPage({ user, d, people, csrf, error: `${to.name} already has this on their list.` }));
          const note = String(form.note || '').replace(/\r\n/g, '\n').trim().slice(0, 300);
          const sent = Number((await db.query("SELECT count(*)::int AS n FROM suggestions WHERE from_user = $1 AND status = 'pending'", [user.id])).rows[0].n);
          if (sent >= 30) return sendA(200, V.suggestPage({ user, d, people, csrf, error: 'You have 30 suggestions waiting for answers. Wait for some to be answered first.' }));
          await db.query(
            `INSERT INTO suggestions (from_user, to_user, source_destination_id, name, city, country, trip_type, operator, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
            [user.id, to.id, d.id, d.name, d.city, d.country, d.trip_type, d.operator, note]);
          return sendA(200, V.suggestPage({ user, d, people, csrf, sentTo: to.name }));
        }
      }
      if (action === 'edit') {
        if (!isOwner) return notFound(res, user);
        if (method === 'GET') return sendA(200, V.formPage({ user, csrf, v: d, action: `/d/${d.id}/edit`, title: 'Edit destination', submitLabel: 'Save changes', cancel: `/d/${d.id}` }));
        if (method === 'POST') {
          const x = parseDestination(form);
          if (!x.ok) return sendA(400, V.formPage({ user, csrf, v: Object.assign({}, form, x.values), errors: x.errors, action: `/d/${d.id}/edit`, title: 'Edit destination', submitLabel: 'Save changes', cancel: `/d/${d.id}` }));
          const v = x.values;
          await db.query(
            `UPDATE destinations SET name=$1, city=$2, country=$3, status=$4, trip_type=$5, operator=$6, notes=$7, stars=$8, days=$9,
               budget_amount=$10, cost_level=$11, visited_on=$12, updated_at=now() WHERE id=$13 AND owner_id=$14`,
            [v.name, v.city, v.country, v.status, v.trip_type, v.operator, v.notes, v.stars, v.days, v.budget_amount, v.cost_level, v.visited_on, d.id, user.list_id]);
          return redirectA('/d/' + d.id);
        }
      }
      if (action === 'delete') {
        if (!isOwner) return notFound(res, user);
        if (method === 'GET') return sendA(200, V.confirmDeletePage({ user, d, csrf }));
        if (method === 'POST') {
          const files = (await db.query('SELECT file FROM photos WHERE destination_id = $1', [d.id])).rows.map((x) => x.file);
          await db.query('DELETE FROM destinations WHERE id = $1 AND owner_id = $2', [d.id, user.list_id]);
          await store.remove(files);
          return redirectA('/list');
        }
      }
      return notFound(res, user);
    }

    // ---- suggestions: nothing lands on your list until you say yes ----
    const sgm = /^\/suggestions\/([^/]+)\/(accept|dismiss)$/.exec(p);
    if (sgm && method === 'POST') {
      if (!UUID.test(sgm[1])) return notFound(res, user);
      const sg = (await db.query("SELECT * FROM suggestions WHERE id = $1 AND to_user = $2 AND status = 'pending'", [sgm[1], user.id])).rows[0];
      if (!sg) return notFound(res, user);
      if (sgm[2] === 'dismiss') {
        await db.query("UPDATE suggestions SET status = 'dismissed', decided_at = now() WHERE id = $1", [sg.id]);
        return redirectA(form.back === 'circle' ? '/circle' : '/');
      }
      const ex = await db.query(
        'SELECT id FROM destinations WHERE owner_id = $1 AND lower(name) = lower($2) AND lower(city) = lower($3) AND lower(country) = lower($4) LIMIT 1', [user.list_id, sg.name, sg.city, sg.country]);
      let id = ex.rows[0] && ex.rows[0].id;
      if (!id) {
        id = (await db.query("INSERT INTO destinations (owner_id, name, city, country, status, trip_type, operator, notes, added_by) VALUES ($1,$2,$3,$4,'want',$5,$6,'',$7) RETURNING id", [user.list_id, sg.name, sg.city, sg.country, sg.trip_type, sg.operator, user.id])).rows[0].id;
      }
      await db.query("UPDATE suggestions SET status = 'accepted', decided_at = now() WHERE id = $1", [sg.id]);
      return redirectA('/d/' + id);
    }

    // ---- my circle ----
    if (method === 'GET' && p === '/circle') {
      const circle = await getCircle();
      const lists = await getLists();
      const others = [...lists].filter((id) => id !== user.list_id);
      const peopleRows = others.length
        ? (await db.query(`SELECT u.id, ${LIST_NAME('u')} AS name FROM users u WHERE u.id IN (${placeholders(others.length, 1)}) ORDER BY u.name`, others)).rows : [];
      const myGroups = (await db.query(
        `SELECT g.id, g.name FROM groups g JOIN group_members gm ON gm.group_id = g.id
          WHERE gm.user_id = $1 AND gm.status = 'active' ORDER BY g.name`, [user.id])).rows;
      const status = ['want', 'going', 'been'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all';
      let who = 'all';
      let ownerIds = [...lists];
      const w = url.searchParams.get('who') || 'all';
      if (/^u:/.test(w) && UUID.test(w.slice(2)) && lists.has(w.slice(2))) { who = w; ownerIds = [w.slice(2)]; }
      else if (/^g:/.test(w) && UUID.test(w.slice(2)) && myGroups.some((g) => g.id === w.slice(2))) {
        who = w;
        const gm = await db.query(
          `SELECT gm.user_id FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = $1 AND gm.status = 'active' AND u.removed_at IS NULL`, [w.slice(2)]);
        const memberIds = gm.rows.map((x) => x.user_id).filter((id) => id === user.id || circle.has(id));
        ownerIds = memberIds.length ? [...new Set((await db.query(`SELECT coalesce(list_owner_id, id) AS l FROM users WHERE id IN (${placeholders(memberIds.length, 1)})`, memberIds)).rows.map((x) => x.l))].filter((id) => lists.has(id)) : [];
        if (!ownerIds.length) ownerIds = [user.list_id];
      }
      const q = await db.query(
        `SELECT d.id, d.owner_id, d.name, d.city, d.country, d.status, d.stars, d.cost_level, d.created_at, ${LIST_NAME('u')} AS owner_name
           FROM destinations d JOIN users u ON u.id = d.owner_id
          WHERE d.owner_id IN (${placeholders(ownerIds.length, 1)})${status === 'all' ? '' : ` AND d.status = $${ownerIds.length + 1}`}
          ORDER BY d.created_at DESC`, status === 'all' ? ownerIds : [...ownerIds, status]);
      const visible = [...circle, user.id];
      const counts = new Map();
      if (q.rows.length) {
        const ids = q.rows.map((x) => x.id);
        const cr = await db.query(
          `SELECT destination_id, count(*)::int AS n FROM comments WHERE destination_id IN (${placeholders(ids.length, 1)}) AND author_id IN (${placeholders(visible.length, ids.length + 1)}) GROUP BY destination_id`,
          [...ids, ...visible]);
        for (const row of cr.rows) counts.set(row.destination_id, row.n);
      }
      const groups = new Map();
      for (const e of q.rows) {
        const key = (e.city || e.name).trim().toLowerCase() + '|' + e.country.trim().toLowerCase();
        if (!groups.has(key)) groups.set(key, { title: e.city || e.name, names: new Set(), country: e.country, entries: [], comment_count: 0, mineId: null });
        const g = groups.get(key);
        if (e.name.toLowerCase() !== (e.city || '').toLowerCase() && e.name.toLowerCase() !== (g.title || '').toLowerCase()) g.names.add(e.name);
        g.entries.push({ id: e.id, owner_id: e.owner_id, owner_name: e.owner_name, mine: e.owner_id === user.list_id, status: e.status, stars: e.stars, cost_level: e.cost_level });
        g.comment_count += counts.get(e.id) || 0;
        if (e.owner_id === user.list_id) g.mineId = e.id;
      }
      // When looking at someone else's list, still show "On your list" for destinations you already have.
      const mineRows = (await db.query('SELECT id, name, city, country FROM destinations WHERE owner_id = $1', [user.list_id])).rows;
      for (const m of mineRows) {
        const g = groups.get((m.city || m.name).trim().toLowerCase() + '|' + m.country.trim().toLowerCase());
        if (g && !g.mineId) g.mineId = m.id;
      }
      const list = [...groups.values()].map((g) => {
        g.where = [[...g.names].join(' / '), g.country].filter(Boolean).join(' · ');
        // Entries from other people first, so "Add to my list" copies theirs.
        g.entries.sort((a, b) => Number(a.mine) - Number(b.mine));
        return g;
      });
      const myListName = (await db.query(`SELECT ${LIST_NAME('u')} AS n FROM users u WHERE u.id = $1`, [user.list_id])).rows[0].n;
      return sendA(200, V.circlePage({ user, myListName, groups: list, who, status, people: peopleRows, myGroups, csrf, suggestions: await pendingSuggestions(user.id) }));
    }

    // ---- people ----
    if (method === 'GET' && p === '/people') {
      const inviter = user.invited_by ? (await db.query('SELECT name FROM users WHERE id = $1 AND removed_at IS NULL', [user.invited_by])).rows[0] : null;
      const invited = (await db.query('SELECT id, name FROM users WHERE invited_by = $1 AND removed_at IS NULL ORDER BY created_at', [user.id])).rows;
      const pending = (await db.query(
        `SELECT i.id, i.created_at, i.expires_at, i.for_name, g.name AS group_name FROM invites i LEFT JOIN groups g ON g.id = i.group_id
          WHERE i.inviter_id = $1 AND i.used_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`, [user.id])).rows;
      const used = Number((await db.query('SELECT count(*)::int AS n FROM invites WHERE inviter_id = $1 AND cancelled_at IS NULL', [user.id])).rows[0].n);
      const myGroups = (await db.query(
        `SELECT g.id, g.name, (SELECT count(*)::int FROM group_members m WHERE m.group_id = g.id AND m.status = 'active') AS member_count
           FROM groups g WHERE g.creator_id = $1 ORDER BY g.name`, [user.id])).rows;
      const memberGroups = (await db.query(
        `SELECT g.id, g.name, cu.name AS creator_name FROM groups g JOIN group_members gm ON gm.group_id = g.id JOIN users cu ON cu.id = g.creator_id
          WHERE gm.user_id = $1 AND gm.status = 'active' AND g.creator_id <> $1 AND cu.removed_at IS NULL ORDER BY g.name`, [user.id])).rows;
      const invRows = (await db.query(
        `SELECT g.id, g.name, cu.name AS creator_name FROM groups g JOIN group_members gm ON gm.group_id = g.id JOIN users cu ON cu.id = g.creator_id
          WHERE gm.user_id = $1 AND gm.status = 'pending' AND cu.removed_at IS NULL ORDER BY g.name`, [user.id])).rows;
      const invitations = [];
      for (const g of invRows) {
        const m = await db.query(`SELECT u.name FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = $1 AND gm.status = 'active' AND u.removed_at IS NULL ORDER BY u.name`, [g.id]);
        invitations.push({ id: g.id, name: g.name, creator_name: g.creator_name, members: m.rows.map((x) => x.name) });
      }
      const done = url.searchParams.get('done');
      const notice = { removed: 'That person was removed.', cancelled: 'Link cancelled.', joined: 'You joined the group.', declined: 'You said no to the group.', left: 'You left the group.', created: 'Group created.', gone: 'Group deleted.' }[done] || '';
      return sendA(200, V.peoplePage({ user, inviter, invited, pending, used, cap: INVITE_CAP, csrf, notice, myGroups, memberGroups, invitations, error: url.searchParams.get('e') === 'cap' ? `You have used all ${INVITE_CAP} invites.` : '' }));
    }
    if (method === 'POST' && p === '/people/invite') {
      let groupId = null;
      if (form.group_id) {
        // Only a group you made can be offered to someone you invite.
        const g = UUID.test(form.group_id) ? await db.query('SELECT id FROM groups WHERE id = $1 AND creator_id = $2', [form.group_id, user.id]) : { rows: [] };
        if (!g.rows.length) return redirectA('/people');
        groupId = g.rows[0].id;
      }
      const forName = String(form.for_name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const created = await db.tx(async (t) => {
        await t.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
        const n = Number((await t.query('SELECT count(*)::int AS n FROM invites WHERE inviter_id = $1 AND cancelled_at IS NULL', [user.id])).rows[0].n);
        if (n >= INVITE_CAP) return null;
        const raw = token();
        const r = await t.query('INSERT INTO invites (token_hash, inviter_id, group_id, expires_at, for_name) VALUES ($1, $2, $3, now() + $4 * interval \'1 day\', $5) RETURNING expires_at', [sha(raw), user.id, groupId, INVITE_DAYS, forName || null]);
        return { raw, expires: r.rows[0].expires_at };
      });
      if (!created) return redirectA('/people?e=cap');
      const expires = new Date(created.expires).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
      return sendA(200, V.inviteCreatedPage({ user, url: `${baseUrl(req)}/join/${created.raw}`, csrf, expires, forName }));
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
          await unlinkPartner(t, person.id);
          await t.query('UPDATE users SET removed_at = now() WHERE id = $1', [person.id]);
          await t.query('DELETE FROM sessions WHERE user_id = $1', [person.id]);
          await t.query('UPDATE invites SET cancelled_at = now() WHERE inviter_id = $1 AND used_at IS NULL AND cancelled_at IS NULL', [person.id]);
        });
        return redirectA('/people?done=removed');
      }
    }

    // ---- groups ----
    if (method === 'POST' && p === '/groups') {
      const name = cleanName(form.name);
      if (!name) return redirectA('/people');
      const count = Number((await db.query('SELECT count(*)::int AS n FROM groups WHERE creator_id = $1', [user.id])).rows[0].n);
      if (count >= 20) return redirectA('/people');
      await db.tx(async (t) => {
        const g = await t.query('INSERT INTO groups (name, creator_id) VALUES ($1, $2) RETURNING id', [name, user.id]);
        await t.query("INSERT INTO group_members (group_id, user_id, status) VALUES ($1, $2, 'active')", [g.rows[0].id, user.id]);
      });
      return redirectA('/people?done=created');
    }
    const gm = /^\/groups\/([^/]+)(?:\/(accept|decline|leave|add|delete|remove\/([^/]+)))?$/.exec(p);
    if (gm) {
      if (!UUID.test(gm[1])) return notFound(res, user);
      const g = (await db.query('SELECT g.id, g.name, g.creator_id, cu.name AS creator_name FROM groups g JOIN users cu ON cu.id = g.creator_id WHERE g.id = $1 AND cu.removed_at IS NULL', [gm[1]])).rows[0];
      if (!g) return notFound(res, user);
      const mine = (await db.query('SELECT status FROM group_members WHERE group_id = $1 AND user_id = $2', [g.id, user.id])).rows[0];
      if (!mine) return notFound(res, user);   // groups are invisible to people who were never asked
      const act = gm[2] || '';
      const isCreator = g.creator_id === user.id;
      if (mine.status === 'pending') {
        if (method === 'POST' && act === 'accept') { await db.query("UPDATE group_members SET status = 'active' WHERE group_id = $1 AND user_id = $2", [g.id, user.id]); return redirectA('/people?done=joined'); }
        if (method === 'POST' && act === 'decline') { await db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [g.id, user.id]); return redirectA('/people?done=declined'); }
        return redirectA('/people');
      }
      if (method === 'GET' && !act) {
        const members = (await db.query(
          `SELECT u.id, u.name, gm.status FROM group_members gm JOIN users u ON u.id = gm.user_id
            WHERE gm.group_id = $1 AND u.removed_at IS NULL AND (gm.status = 'active' OR $2) ORDER BY (u.id = $3) DESC, u.name`, [g.id, isCreator, g.creator_id])).rows;
        let candidates = [];
        if (isCreator) {
          const circle = await getCircle();
          const taken = new Set((await db.query('SELECT user_id FROM group_members WHERE group_id = $1', [g.id])).rows.map((x) => x.user_id));
          const ids = [...circle].filter((id) => !taken.has(id));
          candidates = ids.length ? (await db.query(`SELECT id, name FROM users WHERE id IN (${placeholders(ids.length, 1)}) ORDER BY name`, ids)).rows : [];
        }
        return sendA(200, V.groupPage({ user, group: g, members, isCreator, candidates, csrf }));
      }
      if (act === 'leave' && method === 'POST') {
        if (isCreator) return notFound(res, user);
        await db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [g.id, user.id]);
        return redirectA('/people?done=left');
      }
      // Only the person who made the group can add, remove, or delete.
      if (!isCreator) return notFound(res, user);
      if (act === 'add' && method === 'POST') {
        const uid = form.user_id;
        if (UUID.test(uid || '') && (await getCircle()).has(uid)) {
          await db.query("INSERT INTO group_members (group_id, user_id, status) VALUES ($1, $2, 'pending') ON CONFLICT DO NOTHING", [g.id, uid]);
        }
        return redirectA('/groups/' + g.id);
      }
      if (/^remove\//.test(act) && method === 'POST') {
        if (UUID.test(gm[3]) && gm[3] !== user.id) await db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [g.id, gm[3]]);
        return redirectA('/groups/' + g.id);
      }
      if (act === 'delete') {
        if (method === 'GET') return sendA(200, V.confirmDeleteGroupPage({ user, group: g, csrf }));
        if (method === 'POST') { await db.query('DELETE FROM groups WHERE id = $1 AND creator_id = $2', [g.id, user.id]); return redirectA('/people?done=gone'); }
      }
      return notFound(res, user);
    }

    // ---- sign-in links for another device (yourself, 15 minutes) or for someone you invited (24 hours) ----
    const makeSigninLink = async (forUserId, minutes) => {
      await db.query('DELETE FROM signin_links WHERE expires_at < now() - interval \'7 days\'');
      const raw = token();
      await db.query('INSERT INTO signin_links (token_hash, user_id, created_by, expires_at) VALUES ($1, $2, $3, now() + $4 * interval \'1 minute\')', [sha(raw), forUserId, user.id, minutes]);
      return `${baseUrl(req)}/signin/${raw}`;
    };
    if (method === 'POST' && p === '/settings/device-link') {
      if (limited(req, 'devlink:' + user.id, 10)) return sendA(429, V.messagePage({ title: 'Slow down', user, active: '', heading: 'Too many links', text: 'Please wait a few minutes and try again.' }));
      return sendA(200, V.signinLinkPage({ user, url: await makeSigninLink(user.id, 15), forName: null }));
    }
    const slm = /^\/people\/signin-link\/([^/]+)$/.exec(p);
    if (method === 'POST' && slm) {
      if (!UUID.test(slm[1])) return notFound(res, user);
      // Only the person who invited someone can make a sign-in link for them.
      const person = (await db.query('SELECT id, name FROM users WHERE id = $1 AND invited_by = $2 AND removed_at IS NULL', [slm[1], user.id])).rows[0];
      if (!person) return notFound(res, user);
      if (limited(req, 'devlink:' + user.id, 10)) return sendA(429, V.messagePage({ title: 'Slow down', user, active: 'circle', heading: 'Too many links', text: 'Please wait a few minutes and try again.' }));
      return sendA(200, V.signinLinkPage({ user, url: await makeSigninLink(person.id, 24 * 60), forName: person.name }));
    }

    // ---- weekly email settings ----
    if (method === 'POST' && p === '/settings/email') {
      const email = String(form.email || '').trim().slice(0, 200);
      const on = form.weekly === 'on';
      const home = form.back === 'home';
      if (email && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return redirectA(home ? '/?email=bad' : '/settings?e=email');
      if (on && !email) return redirectA(home ? '/?email=bad' : '/settings?e=email');
      await db.query('UPDATE users SET email = $2, weekly_email = $3, email_token = coalesce(email_token, $4) WHERE id = $1', [user.id, email || null, on, token()]);
      return redirectA(home ? '/?email=on' : '/settings?saved=1');
    }

    // ---- travel partner ----
    if (method === 'POST' && p === '/partner/ask') {
      const to = form.user_id;
      if (!UUID.test(to || '') || !(await getCircle()).has(to)) return redirectA('/settings?e=partner');
      if (await hasPartner(db, user.id) || await hasPartner(db, to)) return redirectA('/settings?e=partner');
      await db.query('INSERT INTO partner_requests (from_user, to_user) VALUES ($1, $2) ON CONFLICT (from_user) DO UPDATE SET to_user = EXCLUDED.to_user, created_at = now()', [user.id, to]);
      return redirectA('/settings?done=asked');
    }
    if (method === 'POST' && p === '/partner/cancel') {
      await db.query('DELETE FROM partner_requests WHERE from_user = $1', [user.id]);
      return redirectA('/settings');
    }
    const pam = /^\/partner\/(accept|decline)\/([^/]+)$/.exec(p);
    if (method === 'POST' && pam) {
      if (!UUID.test(pam[2])) return notFound(res, user);
      if (pam[1] === 'decline') {
        await db.query('DELETE FROM partner_requests WHERE from_user = $1 AND to_user = $2', [pam[2], user.id]);
        return redirectA(form.back === 'settings' ? '/settings' : '/');
      }
      const ok = await db.tx(async (t) => {
        await t.query('LOCK TABLE partner_requests IN EXCLUSIVE MODE');
        const r = (await t.query(
          `SELECT r.from_user FROM partner_requests r JOIN users u ON u.id = r.from_user WHERE r.from_user = $1 AND r.to_user = $2 AND u.removed_at IS NULL`, [pam[2], user.id])).rows[0];
        if (!r) return false;
        if (await hasPartner(t, user.id) || await hasPartner(t, r.from_user)) return false;
        await linkPartners(t, r.from_user, user.id);
        return true;
      });
      return redirectA(ok ? '/settings?done=linked' : '/settings?e=partner');
    }
    if (p === '/partner/unlink') {
      const partner = await partnerOf(db, user.id);
      if (!partner) return redirectA('/settings');
      if (method === 'GET') return sendA(200, V.confirmUnlinkPage({ user, partner, csrf }));
      if (method === 'POST') {
        await db.tx(async (t) => { await unlinkPartner(t, user.id); });
        return redirectA('/settings?done=unlinked');
      }
    }

    // Claude requests per day (Get ideas and Tell me more share the same limit).
    const claudeUsedToday = async (uid) => Number((await db.query(
      `SELECT count(*)::int AS n FROM idea_requests
        WHERE ($1::uuid IS NULL OR user_id = $1) AND (created_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date
          AND (status = 'ok' OR (status = 'pending' AND created_at > now() - interval '3 minutes'))`, [uid, ideas.timezone])).rows[0].n);

    // ---- Tell me more: a saved, shared travel guide per place ----
    if (method === 'POST' && p === '/guide') {
      const name = String(form.name || '').trim().slice(0, 100);
      const city = String(form.city || '').trim().slice(0, 80);
      const country = String(form.country || '').trim().slice(0, 80);
      const dId = UUID.test(form.d || '') ? form.d : '';
      if (!name) return notFound(res, user);
      const key = placeKey(name, city, country);
      const q = dId ? '?d=' + dId : '';
      const have = (await db.query('SELECT id FROM guides WHERE place_key = $1', [key])).rows[0];
      if (have) return redirectA(`/guide/${have.id}${q}`);
      const back = /^\/(d|ideas)\/[0-9a-f-]{36}$/.test(form.back || '') ? form.back : '/list';
      const fail = (status, text) => sendA(status, V.messagePage({ title: 'Tell me more', user, active: 'list', heading: 'Tell me more', text, link: [back, '← Back'] }));
      if (!ideas.enabled) return fail(200, 'Tell me more is not turned on yet. The owner needs to add the Claude key in Render.');
      if (limited(req, 'ideas', 20)) return fail(429, 'Too many tries. Wait a few minutes.');
      const ins = await db.query("INSERT INTO idea_requests (user_id, prompt, model, kind) VALUES ($1, $2, $3, 'guide') RETURNING id", [user.id, name.slice(0, 200), ideas.model]);
      const rid = ins.rows[0].id;
      if (await claudeUsedToday(user.id) > ideas.perPerson || await claudeUsedToday(null) > ideas.dailyCap) {
        await db.query('DELETE FROM idea_requests WHERE id = $1', [rid]);
        return fail(429, `You have used your ${ideas.perPerson} Claude requests for today (Get ideas and Tell me more share them). They reset at midnight.`);
      }
      try {
        const r = await ideas.guide({ name, city, country, trip_type: String(form.trip_type || '') });
        let pics = [];
        try { pics = await webPhotos.find({ name, city, country, highlights: r.guide.highlights.map((h) => h.name) }); } catch (e) { console.error('photo search failed:', e && e.message); }
        const g = (await db.query(
          `INSERT INTO guides (place_key, name, city, country, content, photos, created_by, photos_checked_at) VALUES ($1,$2,$3,$4,$5,'[]',$6,now())
           ON CONFLICT (place_key) DO UPDATE SET place_key = EXCLUDED.place_key RETURNING id`,
          [key, name, city, country, JSON.stringify(r.guide), user.id])).rows[0];
        if (pics.length) await keepGuidePhotos(g.id, pics);
        await db.query("UPDATE idea_requests SET status = 'ok', input_tokens = $2, output_tokens = $3, cost_usd = $4 WHERE id = $1",
          [rid, r.usage.input, r.usage.output, r.costUsd.toFixed(5)]);
        return redirectA(`/guide/${g.id}${q}`);
      } catch (e) {
        console.error('guide error:', e && e.message);
        await db.query("UPDATE idea_requests SET status = 'failed', error = $2 WHERE id = $1", [rid, String(e && e.message).slice(0, 200)]);
        return fail(502, 'Claude did not answer this time. That try did not count against your limit. Please try again in a minute.');
      }
    }
    const gdm = /^\/guide\/([0-9a-f-]{36})(\/copy|\/add)?$/.exec(p);
    if (gdm) {
      const g = (await db.query('SELECT id, name, city, country, content, photos, photos_checked_at FROM guides WHERE id = $1', [gdm[1]])).rows[0];
      if (!g) return notFound(res, user);
      // No photos yet, or photos from a different source than the one the app now uses (Wikimedia before Pexels)?
      // Look again, at most once a day (every 10 minutes right after a switch of source).
      const since = g.photos_checked_at ? Date.now() - new Date(g.photos_checked_at) : Infinity;
      const oldSource = g.photos.length && (g.photos[0].source || 'wikimedia') !== webPhotos.source && webPhotos.source !== 'none';
      if (method === 'GET' && ((!g.photos.length && since > 24 * 3600e3) || (oldSource && since > 600e3))) {
        await db.query('UPDATE guides SET photos_checked_at = now() WHERE id = $1', [g.id]);
        try {
          const pics = await webPhotos.find({ name: g.name, city: g.city, country: g.country, highlights: (g.content.highlights || []).map((h) => h.name) });
          if (pics.length) g.photos = await keepGuidePhotos(g.id, pics);
        } catch (e) { console.error('photo search failed:', e && e.message); }
      }
      const dId = method === 'POST' ? form.d : url.searchParams.get('d');
      let dest = null;
      if (UUID.test(dId || '')) {
        const d = (await db.query('SELECT id, name, owner_id, notes FROM destinations WHERE id = $1', [dId])).rows[0];
        if (d && (await canSee(d.owner_id))) dest = Object.assign(d, { mine: canEdit(user.list_id, d.owner_id) });
      }
      // Is this place already on my list?
      const onMine = (await db.query(
        `SELECT id FROM destinations WHERE owner_id = $1 AND lower(name) = lower($2) AND lower(city) = lower($3) AND lower(country) = lower($4) LIMIT 1`,
        [user.list_id, g.name, g.city, g.country])).rows[0];
      if (gdm[2] === '/add' && method === 'POST') {
        if (onMine) return redirectA(`/d/${onMine.id}`);
        const notes = 'From Tell me more: ' + g.content.highlights.map((h) => h.name).join('; ') + '.';
        const ins = await db.query(
          "INSERT INTO destinations (owner_id, name, city, country, status, notes, added_by) VALUES ($1,$2,$3,$4,'want',$5,$6) RETURNING id",
          [user.list_id, g.name, g.city, g.country, notes.slice(0, 2000), user.id]);
        return redirectA(`/d/${ins.rows[0].id}`);
      }
      if (gdm[2] === '/copy' && method === 'POST') {
        if (!dest || !dest.mine) return notFound(res, user);
        const add = 'From Tell me more: ' + g.content.highlights.map((h) => h.name).join('; ') + '.';
        const notes = (dest.notes ? dest.notes.trim() + '\n\n' : '') + add;
        if (!(dest.notes || '').includes(add)) await db.query('UPDATE destinations SET notes = $2, updated_at = now() WHERE id = $1', [dest.id, notes.slice(0, 2000)]);
        return redirectA(`/d/${dest.id}`);
      }
      if (method === 'GET' && !gdm[2]) return sendA(200, V.guidePage({ user, csrf, g, dest, onMineId: onMine ? onMine.id : null }));
      return notFound(res, user);
    }

    // ---- get ideas ----
    const idm = /^\/ideas(?:\/([^/]+)(?:\/(add|save|unsave))?)?$/.exec(p);
    if (idm || p === '/ideas/usage') {
      const TZ = ideas.timezone;
      const usedToday = async (uid) => Number((await db.query(
        `SELECT count(*)::int AS n FROM idea_requests
          WHERE ($1::uuid IS NULL OR user_id = $1) AND (created_at AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date
            AND (status = 'ok' OR (status = 'pending' AND created_at > now() - interval '3 minutes'))`, [uid, TZ])).rows[0].n);
      const limitsFor = async () => ({ left: Math.max(0, ideas.perPerson - await usedToday(user.id)), perPerson: ideas.perPerson, tz: TZ });
      const recentFor = async () => (await db.query(
        `SELECT id, prompt, ideas, created_at FROM idea_requests WHERE user_id = $1 AND status = 'ok' AND kind = 'ideas' AND saved_at IS NULL ORDER BY created_at DESC LIMIT 5`, [user.id])).rows;
      // Saved sets belong to the list, so travel partners share them.
      const savedFor = async () => (await db.query(
        `SELECT r.id, r.prompt, r.ideas, r.saved_at, u.name AS asked_by, r.user_id FROM idea_requests r JOIN users u ON u.id = r.user_id
          WHERE r.saved_list = $1 AND r.saved_at IS NOT NULL AND r.status = 'ok' AND r.kind = 'ideas' ORDER BY r.saved_at DESC`, [user.list_id])).rows;
      const askPage = async (status, extra) => sendA(status, V.ideasPage(Object.assign({ user, csrf, enabled: ideas.enabled, limits: await limitsFor(), recent: await recentFor(), saved: await savedFor(), notice: url.searchParams.get('removed') ? 'Removed from Saved ideas.' : '' }, extra)));

      if (p === '/ideas/usage') {
        const owner = (await db.query('SELECT id FROM users WHERE removed_at IS NULL ORDER BY created_at ASC LIMIT 1')).rows[0];
        if (method !== 'GET' || !owner || owner.id !== user.id) return notFound(res, user);
        const sum = (await db.query(
          `SELECT count(*) FILTER (WHERE status = 'ok')::int AS ok, count(*) FILTER (WHERE status = 'failed')::int AS failed,
                  coalesce(sum(cost_usd) FILTER (WHERE status = 'ok'), 0)::float AS cost,
                  coalesce(sum(input_tokens + output_tokens), 0)::int AS tokens
             FROM idea_requests WHERE date_trunc('month', created_at AT TIME ZONE $1) = date_trunc('month', now() AT TIME ZONE $1)`, [TZ])).rows[0];
        const people = (await db.query(
          `SELECT u.name, count(*)::int AS n, coalesce(sum(r.cost_usd), 0)::float AS cost
             FROM idea_requests r JOIN users u ON u.id = r.user_id
            WHERE r.status = 'ok' AND date_trunc('month', r.created_at AT TIME ZONE $1) = date_trunc('month', now() AT TIME ZONE $1)
            GROUP BY u.name ORDER BY n DESC`, [TZ])).rows;
        return sendA(200, V.ideasUsagePage({ user, sum, people, today: await usedToday(null), cap: ideas.dailyCap, perPerson: ideas.perPerson, model: ideas.model, enabled: ideas.enabled }));
      }

      if (!idm[1]) {
        if (method === 'GET') return askPage(200, {});
        if (method === 'POST') {
          if (!ideas.enabled) return askPage(200, {});
          if (limited(req, 'ideas', 20)) return askPage(429, { error: 'Too many tries. Wait a few minutes.' });
          const prompt = String(form.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 200);
          let avoid = [];
          if (form.more_from && UUID.test(form.more_from)) {
            const prev = (await db.query("SELECT ideas FROM idea_requests WHERE id = $1 AND user_id = $2 AND status = 'ok' AND kind = 'ideas'", [form.more_from, user.id])).rows[0];
            if (prev && Array.isArray(prev.ideas)) avoid = prev.ideas.map((i) => i.name);
          }
          // Don't keep suggesting the same places: also skip what Claude suggested to this list in the last few sets.
          const earlier = (await db.query(
            `SELECT r.ideas FROM idea_requests r JOIN users u ON u.id = r.user_id
              WHERE coalesce(u.list_owner_id, u.id) = $1 AND r.status = 'ok' AND r.kind = 'ideas' ORDER BY r.created_at DESC LIMIT 8`, [user.list_id])).rows;
          for (const e of earlier) for (const i of (Array.isArray(e.ideas) ? e.ideas : [])) if (i && i.name && !avoid.includes(i.name)) avoid.push(i.name);
          avoid = avoid.slice(0, 40);
          const ins = await db.query("INSERT INTO idea_requests (user_id, prompt, model) VALUES ($1, $2, $3) RETURNING id", [user.id, prompt, ideas.model]);
          const rid = ins.rows[0].id;
          const mine = await usedToday(user.id);
          const all = await usedToday(null);
          if (mine > ideas.perPerson || all > ideas.dailyCap) {
            await db.query('DELETE FROM idea_requests WHERE id = $1', [rid]);
            return askPage(429, { prompt, error: mine > ideas.perPerson
              ? `You have used your ${ideas.perPerson} idea requests for today. They reset at midnight.`
              : 'The group has used up its idea requests for today. Please try again tomorrow.' });
          }
          try {
            const list = (await db.query('SELECT name, country, status, stars, days, budget_amount, cost_level, trip_type FROM destinations WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 60', [user.list_id])).rows;
            const r = await ideas.complete({ prompt, list, avoid });
            await db.query("UPDATE idea_requests SET status = 'ok', ideas = $2, input_tokens = $3, output_tokens = $4, cost_usd = $5 WHERE id = $1",
              [rid, JSON.stringify(r.ideas), r.usage.input, r.usage.output, r.costUsd.toFixed(5)]);
            return redirectA('/ideas/' + rid);
          } catch (e) {
            console.error('ideas error:', e && e.message);
            await db.query("UPDATE idea_requests SET status = 'failed', error = $2 WHERE id = $1", [rid, String(e && e.message).slice(0, 200)]);
            return askPage(502, { prompt, error: 'Claude did not answer this time. That try did not count against your limit. Please try again in a minute.' });
          }
        }
        return notFound(res, user);
      }

      if (!UUID.test(idm[1])) return notFound(res, user);
      const rq = (await db.query(
        `SELECT r.id, r.prompt, r.ideas, r.saved_at, r.user_id, u.name AS asked_by FROM idea_requests r JOIN users u ON u.id = r.user_id
          WHERE r.id = $1 AND r.status = 'ok' AND r.kind = 'ideas' AND (r.user_id = $2 OR (r.saved_at IS NOT NULL AND r.saved_list = $3))`, [idm[1], user.id, user.list_id])).rows[0];
      if (!rq) return notFound(res, user);
      const items = Array.isArray(rq.ideas) ? rq.ideas : [];
      if (!idm[2] && method === 'GET') {
        const a = url.searchParams.get('added');
        const gk = new Map((await db.query('SELECT id, place_key FROM guides')).rows.map((x) => [x.place_key, x.id]));
        for (const it of items) it.guideId = gk.get(placeKey(it.name, it.city, it.country)) || null;
        return sendA(200, V.ideasResultPage({ user, csrf, rq, items, limits: await limitsFor(), enabled: ideas.enabled, notice: a !== null && items[Number(a)] ? items[Number(a)].name + ' is on your list.' : (url.searchParams.get('saved') ? 'Saved. Find these any time under Saved ideas on Get ideas.' : '') }));
      }
      if (idm[2] === 'save' && method === 'POST') {
        await db.query('UPDATE idea_requests SET saved_at = now(), saved_list = $2 WHERE id = $1', [rq.id, user.list_id]);
        return redirectA(`/ideas/${rq.id}?saved=1`);
      }
      if (idm[2] === 'unsave' && method === 'POST') {
        await db.query('UPDATE idea_requests SET saved_at = NULL, saved_list = NULL WHERE id = $1', [rq.id]);
        return redirectA(form.back === 'set' ? `/ideas/${rq.id}` : '/ideas?removed=1');
      }
      if (idm[2] === 'add' && method === 'POST') {
        const i = /^\d{1,2}$/.test(String(form.i)) ? Number(form.i) : -1;
        const it = items[i];
        if (!it) return notFound(res, user);
        const dup = (await db.query('SELECT 1 FROM destinations WHERE owner_id = $1 AND lower(name) = lower($2) LIMIT 1', [user.list_id, it.name])).rows.length;
        if (!dup) {
          const note = `Idea from Claude: ${it.why}${it.days ? ` About ${it.days} days` : ''}${it.rough_cost ? `, roughly ${it.rough_cost} per person plus airfare` : ''}.`.slice(0, 1000);
          await db.query(
            "INSERT INTO destinations (owner_id, name, city, country, status, trip_type, notes, added_by) VALUES ($1,$2,$3,$4,'want',$5,$6,$7)",
            [user.list_id, it.name, it.city || '', it.country || '', it.trip_type, note, user.id]);
        }
        items[i].added = true;
        await db.query('UPDATE idea_requests SET ideas = $2 WHERE id = $1', [rq.id, JSON.stringify(items)]);
        return redirectA(`/ideas/${rq.id}?added=${i}`);
      }
      return notFound(res, user);
    }

    // ---- settings ----
    if (p === '/settings') {
      if (method === 'GET') {
        const partner = await partnerOf(db, user.id);
        let candidates = [], asked = null;
        const asks = await partnerAsksFor(user.id);
        if (!partner) {
          asked = (await db.query('SELECT u.id, u.name FROM partner_requests r JOIN users u ON u.id = r.to_user WHERE r.from_user = $1 AND u.removed_at IS NULL', [user.id])).rows[0] || null;
          const circle = [...(await getCircle())];
          candidates = circle.length ? (await db.query(
            `SELECT u.id, u.name FROM users u WHERE u.id IN (${placeholders(circle.length, 1)}) AND u.removed_at IS NULL AND u.list_owner_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM users x WHERE x.list_owner_id = u.id) ORDER BY u.name`, circle)).rows : [];
        }
        const notice = { saved: 'Saved.', linked: 'You are now travel partners. Your lists are merged into one.', unlinked: 'You are no longer travel partners. Each of you has your own list again.', asked: 'Asked. They will see it on their Home page.' }[url.searchParams.get('done') || (url.searchParams.get('saved') ? 'saved' : '')] || '';
        const ow = (await db.query('SELECT id FROM users WHERE removed_at IS NULL ORDER BY created_at ASC LIMIT 1')).rows[0];
        return sendA(200, V.settingsPage({ user, csrf, isOwner: Boolean(ow && ow.id === user.id), notice, partner, candidates, asked, asks, emailOn: mailer.enabled, error: url.searchParams.get('e') === 'partner' ? 'That did not work. One of you may already have a travel partner.' : url.searchParams.get('e') === 'email' ? 'Please enter a full email address, like name@example.com.' : '' }));
      }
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
        await db.tx(async (t) => { await unlinkPartner(t, user.id); });
        const files = (await db.query('SELECT file FROM photos WHERE uploader_id = $1', [user.id])).rows.map((x) => x.file);
        await db.query('DELETE FROM users WHERE id = $1', [user.id]);
        await store.remove(files);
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

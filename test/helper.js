'use strict';
const { createPgDb, createPgliteDb, migrate } = require('../lib/db');
const { createApp } = require('../lib/app');

const SETUP = 'setup-code-1';
let shared = null;

async function getDb() {
  if (shared) return shared;
  shared = process.env.TEST_DATABASE_URL ? createPgDb(process.env.TEST_DATABASE_URL) : await createPgliteDb();
  await migrate(shared);
  return shared;
}

async function start(opts = {}) {
  const db = await getDb();
  await db.query('TRUNCATE users, sessions, invites, destinations CASCADE');
  const app = createApp({ db, secret: 'test-secret-0123456789', setupCode: SETUP, publicUrl: '', secureCookies: false, uploadDir: opts.uploadDir, ideas: opts.ideas, mailer: opts.mailer, cronSecret: opts.cronSecret, webPhotos: opts.webPhotos });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  return { db, base, close: () => new Promise((r) => app.close(r)) };
}

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, path, form, extraHeaders = {}) {
    const headers = Object.assign({}, extraHeaders);
    if (this.cookie) headers.cookie = this.cookie;
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    const res = await fetch(this.base + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const [pair] = c.split(';');
      const [k, v] = pair.split('=');
      if (k === 'bl_session') this.cookie = v ? `${k}=${v}` : '';
    }
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, location: res.headers.get('location') };
  }
  // POST raw bytes (used for photo uploads), with an optional CSRF header.
  async raw(path, buf, headers = {}) {
    const hs = Object.assign({ 'content-type': 'image/jpeg' }, headers);
    if (this.cookie) hs.cookie = this.cookie;
    const res = await fetch(this.base + path, { method: 'POST', headers: hs, body: buf });
    const text = await res.text();
    return { status: res.status, text };
  }
  async upload(path, buf, headers = {}) { return this.raw(path, buf, Object.assign({ 'x-csrf-token': await this.csrf() }, headers)); }
  get(path, h) { return this.req('GET', path, null, h); }
  post(path, form, h) { return this.req('POST', path, form, h); }
  async csrf() {
    const r = await this.get('/settings');
    const m = /name="_csrf" value="([^"]+)"/.exec(r.text);
    return m ? m[1] : '';
  }
  // POST with a valid CSRF token.
  async act(path, form = {}, h) { return this.post(path, Object.assign({ _csrf: await this.csrf() }, form), h); }
}

async function setupOwner(base, name = 'Rick') {
  const c = new Client(base);
  const r = await c.post('/setup', { name, code: SETUP });
  if (r.status !== 303) throw new Error('setup failed ' + r.status);
  return c;
}

async function makeInvite(inviter) {
  const r = await inviter.act('/people/invite');
  if (r.status !== 200) throw new Error('invite failed ' + r.status);
  const m = /value="[^"]*\/join\/([A-Za-z0-9_-]+)"/.exec(r.text);
  return m[1];
}

async function joinAs(base, inviter, name) {
  const token = await makeInvite(inviter);
  const c = new Client(base);
  const r = await c.post('/join/' + token, { name });
  if (r.status !== 303) throw new Error('join failed ' + r.status);
  return { client: c, token };
}

const WANT = (name) => ({ name, city: 'Somewhere', country: 'Nowhere', status: 'want', notes: 'Secret note for ' + name });
async function addDestination(client, fields) {
  const r = await client.act('/add', fields);
  if (r.status !== 303) throw new Error('add failed ' + r.status + r.text.slice(0, 300));
  return r.location.replace(/^.*\/d\//, '');
}

module.exports = { start, Client, setupOwner, makeInvite, joinAs, addDestination, WANT, SETUP };

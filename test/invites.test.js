'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, Client, setupOwner, makeInvite, joinAs, addDestination, WANT, SETUP } = require('./helper');

test('first-time setup needs the setup code and works only once', async () => {
  const s = await start();
  try {
    const c = new Client(s.base);
    assert.equal((await c.get('/')).status, 303);
    assert.equal((await c.post('/setup', { name: 'Rick', code: 'nope' })).status, 401);
    assert.equal((await c.post('/setup', { name: 'Rick', code: '' })).status, 401);
    assert.equal((await c.get('/list')).status, 401);
    assert.equal((await c.post('/setup', { name: 'Rick', code: SETUP })).status, 303);
    assert.equal((await c.get('/list')).status, 200);
    const again = new Client(s.base);
    assert.equal((await again.get('/setup')).status, 404);
    assert.equal((await again.post('/setup', { name: 'Eve', code: SETUP })).status, 404);
    assert.equal((await s.db.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 1);
  } finally { await s.close(); }
});

test('an invite link works once, names the inviter, and links the new person to them', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const token = await makeInvite(rick);
    const anon = new Client(s.base);
    const page = await anon.get('/join/' + token);
    assert.equal(page.status, 200);
    assert.match(page.text, /Rick invited you/);
    assert.equal((await anon.post('/join/' + token, { name: '   ' })).status, 400);
    assert.equal((await anon.post('/join/' + token, { name: 'Dana' })).status, 303);
    assert.equal((await anon.get('/list')).status, 200);
    const second = new Client(s.base);
    assert.match((await second.get('/join/' + token)).text, /expired/);
    assert.match((await second.post('/join/' + token, { name: 'Eve' })).text, /expired/);
    assert.equal((await second.get('/list')).status, 401);
    const u = (await s.db.query("SELECT u.name, i.name AS inviter FROM users u JOIN users i ON i.id = u.invited_by WHERE u.name = 'Dana'")).rows;
    assert.equal(u.length, 1);
    assert.equal(u[0].inviter, 'Rick');
  } finally { await s.close(); }
});

test('two people racing for the same link: only one gets in', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const token = await makeInvite(rick);
    const a = new Client(s.base), b = new Client(s.base);
    const [ra, rb] = await Promise.all([a.post('/join/' + token, { name: 'A' }), b.post('/join/' + token, { name: 'B' })]);
    assert.deepEqual([ra.status, rb.status].filter((x) => x === 303).length, 1);
    assert.equal((await s.db.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 2);
  } finally { await s.close(); }
});

test('expired, cancelled and made-up links are refused without errors', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const old = await makeInvite(rick);
    await s.db.query("UPDATE invites SET expires_at = now() - interval '1 minute'");
    assert.match((await new Client(s.base).get('/join/' + old)).text, /expired/);
    const cancelled = await makeInvite(rick);
    const pending = (await s.db.query('SELECT id FROM invites WHERE expires_at > now()')).rows[0].id;
    await rick.act(`/people/invite/${pending}/cancel`);
    assert.match((await new Client(s.base).get('/join/' + cancelled)).text, /expired/);
    for (const bad of ['x', 'a'.repeat(43), '../../etc', '%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00']) {
      const r = await new Client(s.base).get('/join/' + bad);
      assert.ok([200, 401, 404].includes(r.status), bad + ' ' + r.status);
      assert.ok(!/Bucket List\b.*joined/.test(r.text));
    }
  } finally { await s.close(); }
});

test('invite links are stored only as hashes', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const token = await makeInvite(rick);
    const rows = (await s.db.query('SELECT token_hash FROM invites')).rows;
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token_hash, token);
    const s2 = JSON.stringify((await s.db.query('SELECT * FROM sessions')).rows);
    assert.ok(!s2.includes(rick.cookie.split('=')[1]));
  } finally { await s.close(); }
});

test('each person can make 15 invites and no more', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    for (let i = 0; i < 15; i++) await makeInvite(rick);
    const r = await rick.act('/people/invite');
    assert.equal(r.status, 303);
    assert.match(r.location, /e=cap/);
    assert.equal((await s.db.query('SELECT count(*)::int AS n FROM invites')).rows[0].n, 15);
  } finally { await s.close(); }
});

test('sign-in lasts 90 days and sign-out ends it', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const d = (await s.db.query("SELECT extract(day FROM expires_at - now())::int AS days FROM sessions")).rows[0].days;
    assert.ok(d >= 89 && d <= 90, 'days ' + d);
    const saved = rick.cookie;
    await rick.act('/logout');
    assert.equal((await rick.get('/list')).status, 401);
    const replay = new Client(s.base); replay.cookie = saved;
    assert.equal((await replay.get('/list')).status, 401);
  } finally { await s.close(); }
});

test('only the inviter can remove someone; removal ends their access but not their invitees\'', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    await addDestination(sam, WANT('Sams Place'));
    const ids = (await s.db.query('SELECT id, name FROM users')).rows;
    const danaId = ids.find((u) => u.name === 'Dana').id;
    const samId = ids.find((u) => u.name === 'Sam').id;

    assert.equal((await sam.get('/people/remove/' + danaId)).status, 404, 'Sam cannot remove Dana');
    assert.equal((await rick.get('/people/remove/' + samId)).status, 404, 'Rick did not invite Sam');
    assert.equal((await sam.act('/people/remove/' + danaId)).status, 404);

    assert.equal((await rick.get('/people/remove/' + danaId)).status, 200);
    assert.equal((await rick.act('/people/remove/' + danaId)).status, 303);
    assert.equal((await dana.get('/list')).status, 401, 'Dana is locked out');
    assert.equal((await sam.get('/list')).status, 200, 'Sam keeps access');
    assert.ok((await sam.get('/list')).text.includes('Sams Place'));
    assert.ok(!(await rick.get('/people')).text.includes('Dana'));
  } finally { await s.close(); }
});

test('a removed person\'s unused invite links stop working', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const token = await makeInvite(dana);
    const danaId = (await s.db.query("SELECT id FROM users WHERE name = 'Dana'")).rows[0].id;
    await rick.act('/people/remove/' + danaId);
    assert.match((await new Client(s.base).get('/join/' + token)).text, /expired/);
  } finally { await s.close(); }
});

test('deleting an account removes the person\'s content and leaves their invitees in place', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    await addDestination(dana, WANT('Danas Place'));
    await addDestination(sam, WANT('Sams Place'));
    assert.equal((await dana.get('/settings/delete')).status, 200);
    assert.equal((await dana.act('/settings/delete')).status, 303);
    assert.equal((await dana.get('/list')).status, 401);
    const left = (await s.db.query("SELECT name FROM destinations")).rows.map((r) => r.name);
    assert.deepEqual(left, ['Sams Place']);
    assert.equal((await sam.get('/list')).status, 200);
    assert.equal((await s.db.query("SELECT invited_by FROM users WHERE name = 'Sam'")).rows[0].invited_by, null);
    assert.equal((await s.db.query("SELECT count(*)::int AS n FROM users WHERE name = 'Dana'")).rows[0].n, 0);
  } finally { await s.close(); }
});

test('a signed-in person opening an invite link does not use it up', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const token = await makeInvite(rick);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    assert.match((await dana.get('/join/' + token)).text, /already in/);
    assert.equal((await dana.post('/join/' + token, { name: 'Again' })).status, 303);
    assert.equal((await s.db.query('SELECT count(*)::int AS n FROM invites WHERE used_at IS NULL')).rows[0].n, 1);
  } finally { await s.close(); }
});

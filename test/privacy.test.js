'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, Client, setupOwner, joinAs, addDestination, WANT } = require('./helper');
const { canView, canEdit } = require('../lib/rules');

test('rules: you see your own and your circle; only the owner edits', () => {
  assert.equal(canView('a', 'a'), true);
  assert.equal(canView('a', 'b'), false);
  assert.equal(canView('a', 'b', new Set(['b'])), true);
  assert.equal(canView('a', 'c', new Set(['b'])), false);
  assert.equal(canView(null, 'b'), false);
  assert.equal(canView(undefined, undefined), false);
  assert.equal(canEdit('a', 'b'), false);
});

test('one person cannot read, edit or delete another person\'s destination', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    // Sam was invited by Dana, so Sam is a friend of a friend of Rick: outside Rick's circle.
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    const id = await addDestination(dana, WANT('Danas Secret Place'));
    const sid = await addDestination(sam, WANT('Sams Secret Place'));

    // A friend in your circle can read but never change someone else's destination.
    assert.equal((await rick.get('/d/' + id)).status, 200);
    assert.equal((await rick.get('/d/' + id + '/edit')).status, 404);
    assert.equal((await rick.act('/d/' + id + '/edit', { name: 'Hacked', status: 'want' })).status, 404);
    assert.equal((await rick.get('/d/' + id + '/delete')).status, 404);
    assert.equal((await rick.act('/d/' + id + '/delete')).status, 404);
    assert.ok((await dana.get('/d/' + id)).text.includes('Danas Secret Place'));
    assert.ok(!(await dana.get('/d/' + id)).text.includes('Hacked'));

    // Outside the circle, and signed out: nothing at all.
    for (const who of [rick, new Client(s.base)]) {
      const id = sid;
      const get = await who.get('/d/' + id);
      assert.ok([404, 401].includes(get.status), 'read status ' + get.status);
      assert.ok(!get.text.includes('Sams Secret Place'));
    }
    assert.equal((await rick.get('/d/' + sid + '/edit')).status, 404);
    assert.equal((await rick.act('/d/' + sid + '/delete')).status, 404);
    assert.ok((await sam.get('/d/' + sid)).text.includes('Sams Secret Place'));
  } finally { await s.close(); }
});

test('lists only show your own destinations', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    await addDestination(rick, WANT('Ricks Place'));
    await addDestination(dana, WANT('Danas Place'));
    const r = (await rick.get('/list')).text;
    const d = (await dana.get('/list')).text;
    assert.ok(r.includes('Ricks Place') && !r.includes('Danas Place'));
    assert.ok(d.includes('Danas Place') && !d.includes('Ricks Place'));
    assert.ok(!(await rick.get('/list?status=want')).text.includes('Danas Place'));
  } finally { await s.close(); }
});

test('missing and other-people\'s destinations look the same, and bad ids never crash', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');   // outside Rick's circle
    const id = await addDestination(sam, WANT('Hidden'));
    const other = await rick.get('/d/' + id);
    const missing = await rick.get('/d/00000000-0000-4000-8000-000000000000');
    assert.equal(other.status, 404);
    assert.equal(missing.status, 404);
    assert.equal(other.text, missing.text);
    for (const bad of ['/d/1', "/d/'%20OR%201=1--", '/d/../../etc/passwd', '/d/%00', '/d/' + 'a'.repeat(500)]) {
      const r = await rick.get(bad);
      assert.ok([400, 404].includes(r.status), bad + ' gave ' + r.status);
    }
  } finally { await s.close(); }
});

test('signed-out visitors see nothing', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const id = await addDestination(rick, WANT('Private'));
    const anon = new Client(s.base);
    for (const p of ['/list', '/add', '/people', '/settings', '/d/' + id, '/d/' + id + '/edit']) {
      const r = await anon.get(p);
      assert.equal(r.status, 401, p);
      assert.ok(!r.text.includes('Private'));
    }
  } finally { await s.close(); }
});

test('forms need a valid CSRF token and a same-site origin', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    assert.equal((await rick.post('/add', WANT('x'))).status, 403);
    assert.equal((await rick.post('/add', Object.assign({ _csrf: 'wrong' }, WANT('x')))).status, 403);
    const csrf = await rick.csrf();
    assert.equal((await rick.post('/add', Object.assign({ _csrf: csrf }, WANT('x')), { origin: 'https://evil.example' })).status, 403);
    assert.equal((await rick.post('/add', Object.assign({ _csrf: csrf }, WANT('x')), { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await rick.post('/add', Object.assign({ _csrf: csrf }, WANT('ok')), { origin: s.base })).status, 303);
    // a browser with a strict privacy setting may send Origin: null; allowed only from the same site
    assert.equal((await rick.post('/add', Object.assign({ _csrf: csrf }, WANT('ok2')), { origin: 'null' })).status, 403);
    assert.equal((await rick.post('/add', Object.assign({ _csrf: csrf }, WANT('ok3')), { origin: 'null', 'sec-fetch-site': 'same-origin' })).status, 303);
    // one person's token does not work for another person
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    assert.equal((await dana.post('/add', Object.assign({ _csrf: csrf }, WANT('x')))).status, 403);
  } finally { await s.close(); }
});

test('user-entered text is escaped on every page', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const id = await addDestination(rick, { name: evil, city: evil, country: '"><b>x</b>', status: 'want', notes: evil });
    for (const p of ['/list', '/d/' + id, '/d/' + id + '/edit', '/d/' + id + '/delete']) {
      const t = (await rick.get(p)).text;
      assert.ok(!t.includes('<script>alert'), p);
      assert.ok(!t.includes('<img src=x'), p);
    }
    await rick.act('/settings', { name: '<b>Bold</b>' });
    const t = (await rick.get('/settings')).text;
    assert.ok(!t.includes('<b>Bold</b>'));
    assert.ok((await rick.get('/people')).text.includes('Bold') === false || !(await rick.get('/people')).text.includes('<b>Bold</b>'));
  } finally { await s.close(); }
});

test('pages send strict security headers and are not cached', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const r = await rick.get('/list');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('referrer-policy'), 'same-origin');
    assert.ok(!/<script>/.test(r.text) && !/ on\w+=/.test(r.text) && !/ style="/.test(r.text), 'no inline script, handlers or styles');
  } finally { await s.close(); }
});

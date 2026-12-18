'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start, Client, setupOwner, joinAs, addDestination, WANT } = require('./helper');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bl-photos-'));
const photoIds = (text) => [...new Set([...text.matchAll(/src="\/photo\/([0-9a-f-]{36})"/g)].map((m) => m[1]))];
const idOf = async (c, name) => new RegExp('value="u:([0-9a-f-]{36})">' + name + '<').exec((await c.get('/circle')).text)[1];

test('photos: owner uploads, friends in the circle see, outsiders and signed-out get nothing', async () => {
  const dir = tmp();
  const s = await start({ uploadDir: dir });
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');   // outside Rick's circle
    const id = await addDestination(rick, WANT('Ricks Spot'));
    const up = await rick.upload('/d/' + id + '/photos', JPEG);
    assert.equal(up.status, 201);
    assert.equal(fs.readdirSync(dir).length, 1);
    const pid = photoIds((await rick.get('/d/' + id)).text)[0];
    assert.ok(pid);
    const mine = await rick.get('/photo/' + pid);
    assert.equal(mine.status, 200);
    assert.equal(mine.headers.get('content-type'), 'image/jpeg');
    assert.equal(mine.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(photoIds((await dana.get('/d/' + id)).text)[0], pid);
    assert.equal((await dana.get('/photo/' + pid)).status, 200);
    assert.equal((await sam.get('/photo/' + pid)).status, 404);
    assert.equal(photoIds((await sam.get('/d/' + id)).text).length, 0);
    assert.equal((await new Client(s.base).get('/photo/' + pid)).status, 401);
    assert.equal((await rick.get('/photo/not-an-id')).status, 404);
    assert.equal((await rick.get('/photo/00000000-0000-4000-8000-000000000000')).status, 404);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('photos: only the owner uploads or deletes; bad uploads are refused', async () => {
  const dir = tmp();
  const s = await start({ uploadDir: dir });
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const id = await addDestination(rick, WANT('Ricks Spot'));
    assert.equal((await dana.upload('/d/' + id + '/photos', JPEG)).status, 404);          // friend cannot add
    assert.equal((await rick.raw('/d/' + id + '/photos', JPEG)).status, 403);             // no CSRF header
    assert.equal((await rick.raw('/d/' + id + '/photos', JPEG, { 'x-csrf-token': 'wrong' })).status, 403);
    assert.equal((await rick.upload('/d/' + id + '/photos', Buffer.from('<script>alert(1)</script>'.repeat(10)))).status, 415);
    assert.equal((await rick.upload('/d/' + id + '/photos', Buffer.from('<html>' .repeat(50)), { 'content-type': 'image/jpeg' })).status, 415);
    assert.equal((await rick.upload('/d/' + id + '/photos', Buffer.concat([JPEG, Buffer.alloc(7 * 1024 * 1024)]))).status, 413);
    assert.equal((await rick.upload('/d/00000000-0000-4000-8000-000000000000/photos', JPEG)).status, 404);
    assert.equal((await rick.upload('/d/nope/photos', JPEG)).status, 404);
    assert.equal((await rick.upload('/d/' + id + '/photos', JPEG, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal(fs.readdirSync(dir).length, 0);
    // the limit per destination
    for (let i = 0; i < 10; i++) assert.equal((await rick.upload('/d/' + id + '/photos', JPEG)).status, 201);
    assert.equal((await rick.upload('/d/' + id + '/photos', JPEG)).status, 409);
    // delete: friend cannot, owner can, and the file goes with it
    const pid = photoIds((await rick.get('/d/' + id)).text)[0];
    assert.equal((await dana.act('/d/' + id + '/photos/' + pid + '/delete')).status, 404);
    assert.equal((await rick.act('/d/' + id + '/photos/' + pid + '/delete')).status, 303);
    assert.equal(fs.readdirSync(dir).length, 9);
    assert.equal((await rick.get('/photo/' + pid)).status, 404);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('photos: deleting a destination or an account removes the files', async () => {
  const dir = tmp();
  const s = await start({ uploadDir: dir });
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const a = await addDestination(rick, WANT('A'));
    const b = await addDestination(dana, WANT('B'));
    await rick.upload('/d/' + a + '/photos', JPEG);
    await dana.upload('/d/' + b + '/photos', JPEG);
    assert.equal(fs.readdirSync(dir).length, 2);
    await rick.act('/d/' + a + '/delete');
    assert.equal(fs.readdirSync(dir).length, 1);
    await dana.act('/settings/delete');
    assert.equal(fs.readdirSync(dir).length, 0);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('photos are off, and say so, when no storage folder is set', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const id = await addDestination(rick, WANT('Ricks Spot'));
    assert.equal((await rick.upload('/d/' + id + '/photos', JPEG)).status, 503);
    const page = (await rick.get('/d/' + id)).text;
    assert.ok(page.includes('Photos turn on after the hosting upgrade') && !page.includes('photo-input'));
  } finally { await s.close(); }
});

test('suggestions: land on a shelf, need a yes, copy only the basics', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    const id = await addDestination(dana, { name: 'Lisbon', city: 'Lisbon', country: 'Portugal', status: 'been', stars: '5', trip_type: 'city visit', notes: 'Private note', budget_amount: '900' });
    const r = await dana.act('/d/' + id + '/suggest', { to: await idOf(dana, 'Rick'), note: 'Go in <b>spring</b>' });
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('Sent to Rick'));
    assert.ok(!(await rick.get('/list')).text.includes('Lisbon'));              // nothing lands without a yes
    const home = (await rick.get('/')).text;
    assert.ok(home.includes('Suggested for you') && home.includes('Dana') && home.includes('Lisbon'));
    assert.ok(home.includes('&lt;b&gt;spring') && !home.includes('<b>spring'));
    assert.ok((await rick.get('/circle')).text.includes('Suggested for you'));
    const sid = /\/suggestions\/([0-9a-f-]{36})\/accept/.exec(home)[1];
    assert.equal((await sam.act('/suggestions/' + sid + '/accept')).status, 404);   // only the recipient decides
    assert.equal((await dana.act('/suggestions/' + sid + '/dismiss')).status, 404);
    const acc = await rick.act('/suggestions/' + sid + '/accept');
    assert.equal(acc.status, 303);
    const page = (await rick.get(acc.location)).text;
    assert.ok(page.includes('Lisbon') && page.includes('Want to go') && !page.includes('Private note') && !page.includes('$900'));
    assert.ok(!(await rick.get('/')).text.includes('Suggested for you'));
    assert.equal((await rick.act('/suggestions/' + sid + '/accept')).status, 404);   // once only
  } finally { await s.close(); }
});

test('suggestions: dismiss, duplicates, people outside the circle, people who already have it', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    const id = await addDestination(dana, WANT('Kyoto'));
    const rickId = await idOf(dana, 'Rick');
    await dana.act('/d/' + id + '/suggest', { to: rickId });
    await dana.act('/d/' + id + '/suggest', { to: rickId });                          // same one again: still one
    const home = (await rick.get('/')).text;
    assert.equal((home.match(/\/accept"/g) || []).length, 1);
    const sid = /\/suggestions\/([0-9a-f-]{36})\/dismiss/.exec(home)[1];
    await rick.act('/suggestions/' + sid + '/dismiss');
    assert.ok(!(await rick.get('/list')).text.includes('Kyoto'));
    assert.ok(!(await rick.get('/')).text.includes('Suggested for you'));
    // Sam is in Dana's circle but not Rick's: Sam cannot see Dana's Kyoto suggestion target Rick
    const samSees = await sam.get('/d/' + id + '/suggest');
    assert.equal(samSees.status, 200);
    assert.ok(!samSees.text.includes('>Rick<'));
    const bad = await sam.act('/d/' + id + '/suggest', { to: rickId });
    assert.equal(bad.status, 400);
    // someone who already has it
    await addDestination(rick, WANT('Kyoto'));
    const dup = await dana.act('/d/' + id + '/suggest', { to: rickId });
    assert.ok(dup.text.includes('already has this'));
    // a removed sender's suggestions disappear
    await dana.act('/d/' + id + '/suggest', { to: await idOf(dana, 'Sam') });
    assert.ok((await sam.get('/')).text.includes('Suggested for you'));
    await rick.act('/people/remove/' + (await idOf(rick, 'Dana')));
    assert.ok(!(await sam.get('/')).text.includes('Suggested for you'));
  } finally { await s.close(); }
});

test('home shows a trip photo from your circle, never from outside it', async () => {
  const dir = tmp();
  const s = await start({ uploadDir: dir });
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');   // outside Rick's circle
    assert.ok(!(await rick.get('/')).text.includes('class="hero"'));      // no photos yet: no picture slot
    const sid = await addDestination(sam, WANT('Sams Spot'));
    await sam.upload('/d/' + sid + '/photos', JPEG);
    assert.ok(!(await rick.get('/')).text.includes('class="hero"'));      // Sam's photo is not Rick's to see
    assert.ok((await dana.get('/')).text.includes('Sams Spot'));
    const did = await addDestination(dana, WANT('Danas Spot'));
    await dana.upload('/d/' + did + '/photos', JPEG);
    const home = (await rick.get('/')).text;
    assert.ok(home.includes('class="hero"') && home.includes('Danas Spot') && !home.includes('Sams Spot'));
    const pid = /src="\/photo\/([0-9a-f-]{36})"/.exec(home)[1];
    assert.equal((await rick.get('/photo/' + pid)).status, 200);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('stylesheet and script links carry a version, and still load with it', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const page = (await rick.get('/')).text;
    const css = /href="(\/style\.css\?v=[0-9a-f]{10})"/.exec(page);
    const js = /src="(\/app\.js\?v=[0-9a-f]{10})"/.exec(page);
    assert.ok(css && js);
    assert.equal((await rick.get(css[1])).status, 200);
    assert.equal((await rick.get(js[1])).status, 200);
    assert.ok((await rick.get(css[1])).text.includes('.hero'));
  } finally { await s.close(); }
});

test('My list shows a thumbnail only for Been there destinations that have a photo', async () => {
  const dir = tmp();
  const s = await start({ uploadDir: dir });
  try {
    const rick = await setupOwner(s.base);
    const been = await addDestination(rick, { name: 'Kyoto', status: 'been', stars: '5' });
    const bare = await addDestination(rick, { name: 'Bare', status: 'been', stars: '3' });
    const want = await addDestination(rick, WANT('Lisbon'));
    await rick.upload('/d/' + been + '/photos', JPEG);
    await rick.upload('/d/' + been + '/photos', JPEG);
    await rick.upload('/d/' + want + '/photos', JPEG);
    const page = (await rick.get('/list')).text;
    assert.equal((page.match(/class="thumb"/g) || []).length, 1);          // Kyoto only, and only one picture
    const pid = /class="thumb" src="\/photo\/([0-9a-f-]{36})"/.exec(page)[1];
    assert.equal((await rick.get('/photo/' + pid)).status, 200);
    const cards = page.split('<a class="card dest');
    assert.ok(cards.find((c) => c.includes('Kyoto')).includes('has-thumb'));
    assert.ok(!cards.find((c) => c.includes('Bare')).includes('has-thumb'));
    assert.ok(!cards.find((c) => c.includes('Lisbon')).includes('has-thumb'));
    assert.ok(!(await rick.get('/list?status=want')).text.includes('class="thumb"'));
    assert.equal(((await rick.get('/list?status=been')).text.match(/class="thumb"/g) || []).length, 1);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('tapping a photo opens a viewer with Close and Previous/Next, with the same access rules', async () => {
  const dir = tmp();
  const s = await start({ uploadDir: dir });
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');       // outside Rick's circle
    const id = await addDestination(rick, WANT('Ricks Spot'));
    await rick.upload('/d/' + id + '/photos', JPEG);
    await rick.upload('/d/' + id + '/photos', JPEG);
    await rick.upload('/d/' + id + '/photos', JPEG);
    const dest = (await rick.get('/d/' + id)).text;
    const links = [...dest.matchAll(/href="\/photo\/([0-9a-f-]{36})\/view"/g)].map((m) => m[1]);
    assert.equal(links.length, 3);                                        // thumbnails open the viewer, not the bare file
    const first = (await rick.get('/photo/' + links[0] + '/view')).text;
    assert.ok(first.includes('Close') && first.includes('href="/d/' + id + '#photos"') && first.includes('1 of 3'));
    assert.ok(first.includes('Next') && !first.includes('Previous'));
    const mid = (await rick.get('/photo/' + links[1] + '/view')).text;
    assert.ok(mid.includes('Previous') && mid.includes('Next') && mid.includes('2 of 3'));
    const last = (await rick.get('/photo/' + links[2] + '/view')).text;
    assert.ok(last.includes('Previous') && !last.includes('Next'));
    assert.equal((await dana.get('/photo/' + links[0] + '/view')).status, 200);   // friend in the circle
    assert.equal((await sam.get('/photo/' + links[0] + '/view')).status, 404);    // outside it
    assert.equal((await new Client(s.base).get('/photo/' + links[0] + '/view')).status, 401);
    assert.equal((await rick.get('/photo/nope/view')).status, 404);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

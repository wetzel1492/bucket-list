'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, Client, setupOwner, joinAs, addDestination, WANT, SETUP } = require('./helper');

const idOf = async (c, name) => { // a user's id, read from the people picker on /circle
  const r = await c.get('/circle');
  const m = new RegExp('value="u:([0-9a-f-]{36})">' + name + '<').exec(r.text);
  return m && m[1];
};
const groupIdFrom = (text, name) => new RegExp('href="/groups/([0-9a-f-]{36})"[^>]*>Open</a>').exec(text.slice(text.indexOf(name)))[1];
async function makeGroup(c, name) {
  await c.act('/groups', { name });
  const r = await c.get('/people');
  return groupIdFrom(r.text, name);
}
async function inviteInto(inviter, groupId) {
  const r = await inviter.act('/people/invite', { group_id: groupId });
  return /\/join\/([A-Za-z0-9_-]+)/.exec(r.text)[1];
}

test('circle: you see people you invited and who invited you, never friends of friends', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    await addDestination(rick, WANT('Ricks Spot'));
    await addDestination(dana, WANT('Danas Spot'));
    await addDestination(sam, WANT('Sams Spot'));
    const r = (await rick.get('/circle')).text;
    assert.ok(r.includes('Ricks Spot') && r.includes('Danas Spot') && !r.includes('Sams Spot'));
    const d = (await dana.get('/circle')).text;
    assert.ok(d.includes('Ricks Spot') && d.includes('Danas Spot') && d.includes('Sams Spot'));
    const sm = (await sam.get('/circle')).text;
    assert.ok(sm.includes('Danas Spot') && sm.includes('Sams Spot') && !sm.includes('Ricks Spot'));
    // "whose list" cannot be used to peek at someone outside the circle
    const samId = await idOf(dana, 'Sam');
    const peek = (await rick.get('/circle?who=u:' + samId)).text;
    assert.ok(!peek.includes('Sams Spot'));
  } finally { await s.close(); }
});

test('removed people disappear from the circle', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const id = await addDestination(dana, WANT('Danas Spot'));
    assert.equal((await rick.get('/d/' + id)).status, 200);
    const danaId = await idOf(rick, 'Dana');
    await rick.act('/people/remove/' + danaId);
    assert.equal((await rick.get('/d/' + id)).status, 404);
  } finally { await s.close(); }
});

test('groups: pending gives no access, accept gives it, leave and delete take it away', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: pat } = await joinAs(s.base, rick, 'Pat');
    const pid = await addDestination(pat, WANT('Pats Spot'));
    assert.equal((await dana.get('/d/' + pid)).status, 404);   // Dana and Pat are both just Rick's friends
    const gid = await makeGroup(rick, 'College');
    const patId = await idOf(rick, 'Pat');
    const danaId = await idOf(rick, 'Dana');
    await rick.act('/groups/' + gid + '/add', { user_id: patId });
    await rick.act('/groups/' + gid + '/add', { user_id: danaId });
    assert.equal((await dana.get('/d/' + pid)).status, 404);   // pending only
    assert.ok((await dana.get('/people')).text.includes('would like to add you to'));
    await dana.act('/groups/' + gid + '/accept');
    assert.equal((await dana.get('/d/' + pid)).status, 404);   // Pat still pending
    await pat.act('/groups/' + gid + '/accept');
    assert.equal((await dana.get('/d/' + pid)).status, 200);
    assert.ok((await dana.get('/circle')).text.includes('Pats Spot'));
    // leaving removes access
    await dana.act('/groups/' + gid + '/leave');
    assert.equal((await dana.get('/d/' + pid)).status, 404);
    // declining gives no access
    await rick.act('/groups/' + gid + '/add', { user_id: danaId });
    await dana.act('/groups/' + gid + '/decline');
    assert.equal((await dana.get('/d/' + pid)).status, 404);
    // deleting the group removes access for members
    await rick.act('/groups/' + gid + '/add', { user_id: danaId });
    await dana.act('/groups/' + gid + '/accept');
    assert.equal((await dana.get('/d/' + pid)).status, 200);
    await rick.act('/groups/' + gid + '/delete');
    assert.equal((await dana.get('/d/' + pid)).status, 404);
  } finally { await s.close(); }
});

test('groups: only the creator can add, remove or delete; strangers cannot even see it', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: pat } = await joinAs(s.base, rick, 'Pat');
    const gid = await makeGroup(rick, 'Club');
    await rick.act('/groups/' + gid + '/add', { user_id: await idOf(rick, 'Dana') });
    await dana.act('/groups/' + gid + '/accept');
    const patId = await idOf(rick, 'Pat');
    assert.equal((await dana.act('/groups/' + gid + '/add', { user_id: patId })).status, 404);
    assert.equal((await dana.get('/groups/' + gid + '/delete')).status, 404);
    assert.equal((await dana.act('/groups/' + gid + '/delete')).status, 404);
    assert.equal((await dana.act('/groups/' + gid + '/remove/' + patId)).status, 404);
    assert.equal((await pat.get('/groups/' + gid)).status, 404);
    assert.equal((await pat.act('/groups/' + gid + '/accept')).status, 404);
    assert.equal((await new Client(s.base).get('/groups/' + gid)).status, 401);
    // the creator can only add people already in their circle
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    const samId = await idOf(dana, 'Sam');
    await rick.act('/groups/' + gid + '/add', { user_id: samId });
    assert.ok(!(await rick.get('/groups/' + gid)).text.includes('<span>Sam'));
    // the creator removes a member
    await rick.act('/groups/' + gid + '/remove/' + (await idOf(rick, 'Dana')));
    assert.ok(!(await rick.get('/groups/' + gid)).text.includes('<span>Dana'));
  } finally { await s.close(); }
});

test('invite into a group: join with it, decline it, someone else\'s group is ignored', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: pat } = await joinAs(s.base, rick, 'Pat');
    const gid = await makeGroup(rick, 'Trip crew');
    await rick.act('/groups/' + gid + '/add', { user_id: await idOf(rick, 'Dana') });
    await dana.act('/groups/' + gid + '/accept');
    const t1 = await inviteInto(rick, gid);
    const page = await new Client(s.base).get('/join/' + t1);
    assert.ok(page.text.includes('Trip crew') && page.text.includes('Dana'));
    const lee = new Client(s.base);
    assert.equal((await lee.post('/join/' + t1, { name: 'Lee', group: 'join' })).status, 303);
    const dId = await addDestination(dana, WANT('Danas Spot'));
    assert.equal((await lee.get('/d/' + dId)).status, 200);          // joined the group
    const t2 = await inviteInto(rick, gid);
    const kim = new Client(s.base);
    await kim.post('/join/' + t2, { name: 'Kim', group: 'skip' });
    assert.equal((await kim.get('/d/' + dId)).status, 404);          // declined the group: sees only Rick
    // Pat cannot use Rick's group for an invite
    const r = await pat.act('/people/invite', { group_id: gid });
    assert.equal(r.status, 303);
    // a deleted group still lets people join
    const t3 = await inviteInto(rick, gid);
    await rick.act('/groups/' + gid + '/delete');
    const zed = new Client(s.base);
    assert.equal((await zed.post('/join/' + t3, { name: 'Zed', group: 'join' })).status, 303);
  } finally { await s.close(); }
});

test('comments: shown only if you can see the author; owner can delete any, authors their own', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: pat } = await joinAs(s.base, rick, 'Pat');
    const id = await addDestination(rick, WANT('Ricks Spot'));
    await dana.act('/d/' + id + '/comment', { body: 'Dana says hi' });
    await pat.act('/d/' + id + '/comment', { body: 'Pat says hi' });
    const r = (await rick.get('/d/' + id)).text;
    assert.ok(r.includes('Dana says hi') && r.includes('Pat says hi'));
    const d = (await dana.get('/d/' + id)).text;
    assert.ok(d.includes('Dana says hi') && !d.includes('Pat says hi'));   // Dana can't see Pat
    // outside the circle, no one can comment
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    assert.equal((await sam.act('/d/' + id + '/comment', { body: 'sneaky' })).status, 404);
    // empty and overlong comments are ignored
    await dana.act('/d/' + id + '/comment', { body: '   ' });
    await dana.act('/d/' + id + '/comment', { body: 'x'.repeat(1001) });
    assert.ok(!(await rick.get('/d/' + id)).text.includes('xxxxxxxxxx'));
    // HTML is escaped
    await dana.act('/d/' + id + '/comment', { body: '<script>alert(1)</script>' });
    const esc = (await rick.get('/d/' + id)).text;
    assert.ok(!esc.includes('<script>alert(1)') && esc.includes('&lt;script&gt;'));
    // deleting
    const danaComment = /action="\/d\/[^/]+\/comment\/([0-9a-f-]{36})\/delete"/.exec((await dana.get('/d/' + id)).text)[1];
    const patComment = [...(await pat.get('/d/' + id)).text.matchAll(/comment\/([0-9a-f-]{36})\/delete/g)][0][1];
    await pat.act('/d/' + id + '/comment/' + danaComment + '/delete');   // not Pat's: nothing happens
    assert.ok((await rick.get('/d/' + id)).text.includes('Dana says hi'));
    await dana.act('/d/' + id + '/comment/' + danaComment + '/delete');   // her own
    assert.ok(!(await rick.get('/d/' + id)).text.includes('Dana says hi'));
    await rick.act('/d/' + id + '/comment/' + patComment + '/delete');    // owner removes any
    assert.ok(!(await rick.get('/d/' + id)).text.includes('Pat says hi'));
  } finally { await s.close(); }
});

test('"I\'ve been here": friends who\'ve been, one visit each, owner cannot add one to own list', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: pat } = await joinAs(s.base, rick, 'Pat');
    const id = await addDestination(rick, WANT('Ricks Spot'));
    assert.equal((await dana.act('/d/' + id + '/been', { stars: '4', cost_level: '2', budget_amount: '$1,200', comment: 'Loved it' })).status, 303);
    await dana.act('/d/' + id + '/been', { stars: '5', comment: 'Even better' });   // updates, doesn't duplicate
    await pat.act('/d/' + id + '/been', { stars: '2', comment: 'Pats opinion' });
    const r = (await rick.get('/d/' + id)).text;
    assert.ok(r.includes('Dana') && r.includes('Even better') && !r.includes('Loved it'));
    assert.equal((r.match(/class="row visit"/g) || []).length, 2);
    const d = (await dana.get('/d/' + id)).text;
    assert.ok(!d.includes('Pats opinion'));
    assert.equal((await dana.act('/d/' + id + '/been', { stars: '9' })).status, 303);   // bad rating ignored
    assert.equal((await rick.act('/d/' + id + '/been', { stars: '5' })).status, 404);   // owner has their own rating
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    assert.equal((await sam.act('/d/' + id + '/been', { stars: '5' })).status, 404);
    await dana.act('/d/' + id + '/unbeen');
    assert.ok(!(await rick.get('/d/' + id)).text.includes('Even better'));
  } finally { await s.close(); }
});

test('add to my list: copies place and trip type as Want to go, not notes; no duplicates', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const id = await addDestination(dana, { name: 'Lisbon', city: 'Lisbon', country: 'Portugal', status: 'been', stars: '5', trip_type: 'city visit', notes: 'Private note', budget_amount: '900' });
    const r = await rick.act('/d/' + id + '/add-to-mine');
    assert.equal(r.status, 303);
    const mine = await rick.get(r.location);
    assert.ok(mine.text.includes('Lisbon') && mine.text.includes('Want to go'));
    assert.ok(!mine.text.includes('Private note') && !mine.text.includes('900'));
    const again = await rick.act('/d/' + id + '/add-to-mine');
    assert.equal(again.location, r.location);                 // no duplicate
    assert.equal(((await rick.get('/list')).text.match(/Lisbon/g) || []).length >= 1, true);
    const { client: sam } = await joinAs(s.base, dana, 'Sam');
    const sr = await sam.act('/d/' + id + '/add-to-mine');
    assert.equal(sr.status, 303);                              // Sam is in Dana's circle
    const { client: lee } = await joinAs(s.base, rick, 'Lee');
    assert.equal((await lee.act('/d/' + id + '/add-to-mine')).status, 404);   // Lee is outside Dana's circle
  } finally { await s.close(); }
});

test('owner recovery: the setup code signs you back in, wrong codes do not, and it is rate limited', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    await joinAs(s.base, rick, 'Dana');
    const fresh = new Client(s.base);
    assert.ok((await fresh.get('/recover')).text.includes('setup code'));
    assert.equal((await fresh.post('/recover', { code: 'nope' })).status, 401);
    const ok = await fresh.post('/recover', { code: SETUP });
    assert.equal(ok.status, 303);
    assert.ok((await fresh.get('/')).text.includes('Rick'));            // the first account, not Dana
    const spam = new Client(s.base);
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await spam.post('/recover', { code: 'bad' + i })).status;
    assert.equal(last, 429);
  } finally { await s.close(); }
});

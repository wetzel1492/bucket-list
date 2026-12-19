'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, Client, setupOwner, joinAs, addDestination, WANT } = require('./helper');

const linkFrom = (text) => /value="[^"]*\/signin\/([A-Za-z0-9_-]+)"/.exec(text)[1];

test('Add another device signs a second device in to the same list, once', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    await addDestination(rick, WANT('Italy'));
    const r = await rick.act('/settings/device-link');
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('15 minutes'));
    const tok = linkFrom(r.text);
    const ipad = new Client(s.base);
    const g = await ipad.get('/signin/' + tok);                 // a message preview opening the link does not use it up
    assert.ok(g.text.includes('Sign in as Rick'));
    assert.equal((await ipad.post('/signin/' + tok, {})).status, 303);
    assert.ok((await ipad.get('/list')).text.includes('Italy'));
    assert.ok((await rick.get('/list')).text.includes('Italy'));  // the phone stays signed in
    const other = new Client(s.base);
    assert.ok((await other.post('/signin/' + tok, {})).text.includes('expired'));   // works once
    assert.ok(!(await other.get('/list')).text.includes('Italy'));
  } finally { await s.close(); }
});

test('an inviter can make a sign-in link only for people they invited', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: eve } = await joinAs(s.base, dana, 'Eve');
    await addDestination(dana, WANT('Peru'));
    const people = (await rick.get('/people')).text;
    const danaId = /action="\/people\/signin-link\/([^"]+)"/.exec(people)[1];
    const r = await rick.act('/people/signin-link/' + danaId);
    assert.ok(r.text.includes('24 hours'));
    const newPhone = new Client(s.base);
    assert.equal((await newPhone.post('/signin/' + linkFrom(r.text), {})).status, 303);
    assert.ok((await newPhone.get('/list')).text.includes('Peru'));
    // Eve did not invite Dana, so she cannot make a link for her; Rick cannot make one for Eve either.
    assert.equal((await eve.act('/people/signin-link/' + danaId)).status, 404);
    const eveId = /action="\/people\/signin-link\/([^"]+)"/.exec((await dana.get('/people')).text)[1];
    assert.equal((await rick.act('/people/signin-link/' + eveId)).status, 404);
    // Garbage and missing tokens are refused.
    assert.ok((await new Client(s.base).post('/signin/' + 'x'.repeat(43), {})).text.includes('expired'));
  } finally { await s.close(); }
});

test('invite links can carry a name: shown while waiting, and filled in on the join page', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const made = await rick.act('/people/invite', { for_name: 'Leigh' });
    assert.match(made.text, /Invite link for Leigh/);
    const url = /value="([^"]*\/join\/[^"]+)"/.exec(made.text)[1];
    assert.match((await rick.get('/people')).text, /For Leigh/);
    const friend = new Client(s.base);
    assert.match((await friend.get(new URL(url).pathname)).text, /id="name"[^>]*value="Leigh"/);
  } finally { await s.close(); }
});

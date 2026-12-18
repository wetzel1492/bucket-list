'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, setupOwner, joinAs, addDestination, Client } = require('./helper');
const { createMailer } = require('../lib/mailer');

const SECRET = 'cron-secret-0123456789abcdef';
function boot(behavior = 'ok') {
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    if (behavior === 'error') return { ok: false, status: 422, json: async () => ({ message: 'bad from address' }) };
    return { ok: true, status: 200, json: async () => ({ id: 'x' }) };
  };
  const mailer = createMailer({ apiKey: 're_test', from: 'My Bucket List <weekly@example.com>', fetchFn });
  return start({ mailer, cronSecret: SECRET }).then((s) => ({ s, sent }));
}
const run = (base, secret = SECRET) => fetch(base + '/tasks/weekly-email', { method: 'POST', headers: { authorization: 'Bearer ' + secret } });

test('weekly email: only people who turned it on, only with something new, and only once a week', async () => {
  const { s, sent } = await boot();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: ed } = await joinAs(s.base, dana, 'Ed');           // not in Rick's circle
    assert.equal((await rick.act('/settings/email', { email: 'rick@example.com', weekly: 'on' })).location, '/settings?saved=1');
    assert.match((await rick.get('/settings')).text, /value="rick@example.com"/);
    await dana.act('/settings/email', { email: 'dana@example.com' });  // saved but not turned on
    const italy = await addDestination(rick, { name: 'Italy', status: 'want' });
    await addDestination(dana, { name: 'Tokyo', country: 'Japan', status: 'been', stars: '5', notes: 'Tsukiji outer market, teamLab, day trip to Nikko' });
    await addDestination(ed, { name: 'SECRET-ED-PLACE', status: 'want' });
    await dana.act('/d/' + italy + '/comment', { body: 'Go in May' });

    assert.equal((await run(s.base, 'wrong-secret-0123456789abcd')).status, 404);
    const r = await (await run(s.base)).json();
    assert.deepEqual(r, { sent: 1, nothing_new: 0, failed: 0 });
    assert.equal(sent.length, 1);
    const m = sent[0].body;
    assert.deepEqual(m.to, ['rick@example.com']);
    assert.equal(sent[0].init.headers.authorization, 'Bearer re_test');
    assert.match(m.subject, /1 new destination/);
    assert.match(m.text, /Tokyo, Japan: Dana has been there/);
    assert.match(m.text, /Dana on Italy: "Go in May"/);
    assert.match(m.text, /Highlights & Attractions: Tsukiji outer market, teamLab, day trip to Nikko/);
    assert.match(m.html, /Highlights &amp; Attractions:<\/strong> Tsukiji/);
    assert.doesNotMatch(m.text + m.html, /SECRET-ED-PLACE/, 'friends of friends stay hidden');
    assert.match(m.headers['List-Unsubscribe'], /\/email\/off\//);

    // Run again the same week: nothing more is sent.
    assert.deepEqual(await (await run(s.base)).json(), { sent: 0, nothing_new: 0, failed: 0 });
    assert.equal(sent.length, 1);

    // Unsubscribe: opening the link only shows a button; the button turns it off.
    const path = new URL(/Turn them off: (\S+)/.exec(m.text)[1]).pathname;
    const anon = new Client(s.base);
    assert.match((await anon.get(path)).text, /Turn off the weekly email/);
    assert.match((await rick.get('/settings')).text, /name="weekly" value="on" checked/);
    assert.match((await anon.post(path, {})).text, /Weekly email turned off/);
    assert.doesNotMatch((await rick.get('/settings')).text, /name="weekly" value="on" checked/);
  } finally { await s.close(); }
});

test('weekly email: bad addresses are refused, a quiet week sends nothing, and a send failure is counted', async () => {
  const { s, sent } = await boot('error');
  try {
    const rick = await setupOwner(s.base);
    assert.equal((await rick.act('/settings/email', { email: 'not-an-email', weekly: 'on' })).location, '/settings?e=email');
    assert.equal((await rick.act('/settings/email', { email: '', weekly: 'on' })).location, '/settings?e=email');
    await rick.act('/settings/email', { email: 'rick@example.com', weekly: 'on' });
    assert.deepEqual(await (await run(s.base)).json(), { sent: 0, nothing_new: 1, failed: 0 });
    assert.equal(sent.length, 0);
  } finally { await s.close(); }
  const b = await boot('error');
  try {
    const rick = await setupOwner(b.s.base);
    const { client: dana } = await joinAs(b.s.base, rick, 'Dana');
    await rick.act('/settings/email', { email: 'rick@example.com', weekly: 'on' });
    await addDestination(dana, { name: 'Peru', status: 'want' });
    assert.deepEqual(await (await run(b.s.base)).json(), { sent: 0, nothing_new: 0, failed: 1 });
  } finally { await b.s.close(); }
});

test('weekly email is off without a key, and the task needs the secret', async () => {
  const s = await start({ cronSecret: SECRET });
  try {
    const owner = await setupOwner(s.base);
    assert.match((await owner.get('/settings')).text, /isn.t switched on for the app yet/);
    assert.deepEqual(await (await run(s.base)).json(), { off: 'email is not set up' });
    assert.equal((await fetch(s.base + '/tasks/weekly-email', { method: 'POST' })).status, 404);
  } finally { await s.close(); }
});

test('Home page: sign up for the weekly email in one step', async () => {
  const { s } = await boot();
  try {
    const rick = await setupOwner(s.base);
    assert.match((await rick.get('/')).text, /Sign me up/);
    assert.equal((await rick.act('/settings/email', { email: 'nope', weekly: 'on', back: 'home' })).location, '/?email=bad');
    assert.match((await rick.get('/?email=bad')).text, /full email address/);
    assert.equal((await rick.act('/settings/email', { email: 'rick@example.com', weekly: 'on', back: 'home' })).location, '/?email=on');
    const home = (await rick.get('/?email=on')).text;
    assert.match(home, /signed up for the weekly email/);
    assert.doesNotMatch(home, /Sign me up/);
    assert.match((await rick.get('/settings')).text, /name="weekly" value="on" checked/);
  } finally { await s.close(); }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, setupOwner, joinAs, addDestination, WANT } = require('./helper');
const { createIdeas } = require('../lib/ideas');

const IDEAS = [
  { name: 'Amalfi Coast', city: 'Positano', country: 'Italy', trip_type: 'self-directed tour', days: 7, rough_cost: '$3,500 to $5,000', why: 'Sea views and great food.' },
  { name: 'Kyoto <b>x</b>', city: 'Kyoto', country: 'Japan', trip_type: 'bogus type', days: 9, rough_cost: '$4,000', why: 'Temples.' },
  { name: 'Patagonia', country: 'Chile', trip_type: 'outdoor adventure', days: 12, rough_cost: '$6,000', why: 'Hiking.' },
];

function fakeFetch(log, behavior = 'ok') {
  return async (url, init) => {
    log.push({ url, init, body: JSON.parse(init.body) });
    if (behavior === 'error') return { ok: false, status: 529, json: async () => ({ error: { type: 'overloaded_error', message: 'secret detail' } }) };
    if (behavior === 'empty') return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', name: 'suggest_destinations', input: { ideas: [] } }], usage: { input_tokens: 10, output_tokens: 5 } }) };
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', name: 'suggest_destinations', input: { ideas: IDEAS } }], usage: { input_tokens: 1200, output_tokens: 800 } }) };
  };
}

async function boot(opts = {}, behavior = 'ok') {
  const log = [];
  const ideas = createIdeas(Object.assign({ apiKey: 'sk-test-key', fetchFn: fakeFetch(log, behavior), perPerson: 2, dailyCap: 3 }, opts));
  const s = await start({ ideas });
  const owner = await setupOwner(s.base);
  return { s, log, owner, ideas };
}

test('Get ideas: off without a key, and says so', async () => {
  const s = await start({ ideas: createIdeas({}) });
  const owner = await setupOwner(s.base);
  const r = await owner.get('/ideas');
  assert.match(r.text, /not turned on yet/);
  const p = await owner.act('/ideas', { prompt: 'beach' });
  assert.doesNotMatch(p.text, /Ideas for you/);
  await s.close();
});

test('Get ideas: one request returns a batch, sends only the list (not notes), and nothing lands until Add', async () => {
  const { s, log, owner } = await boot();
  await addDestination(owner, Object.assign({}, WANT('Lisbon'), { notes: 'PRIVATE-NOTE-XYZ', status: 'been', stars: '4', days: '9', budget_amount: '4000', trip_type: 'city visit' }));
  const r = await owner.act('/ideas', { prompt: 'sunny and relaxed' });
  assert.equal(r.status, 303);
  assert.equal(log.length, 1);
  const body = log[0].body;
  assert.equal(log[0].init.headers['x-api-key'], 'sk-test-key');
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.equal(body.tool_choice, undefined);   // Sonnet 5.5 rejects forced tool choice with a 400
  assert.equal(body.temperature, undefined);
  assert.equal(body.thinking, undefined);
  const sent = JSON.stringify(body);
  assert.match(sent, /Lisbon/);
  assert.match(sent, /sunny and relaxed/);
  assert.match(sent, /4 of 5 stars, 9 days, spent about \$4000, city visit/);
  assert.doesNotMatch(sent, /PRIVATE-NOTE-XYZ/);
  const page = await owner.get(r.location);
  assert.match(page.text, /Amalfi Coast/);
  assert.match(page.text, /7 days/);
  assert.doesNotMatch(page.text, /<b>x<\/b>/);        // escaped
  const list = await owner.get('/list');
  assert.doesNotMatch(list.text, /Amalfi/);             // nothing added yet
  const add = await owner.act(r.location + '/add', { i: '0' });
  assert.equal(add.status, 303);
  const list2 = await owner.get('/list');
  assert.match(list2.text, /Amalfi Coast/);
  const again = await owner.get(r.location);
  assert.match(again.text, /On your list/);
  await owner.act(r.location + '/add', { i: '0' });   // twice does not duplicate
  const list3 = await owner.get('/list');
  assert.equal((list3.text.match(/Amalfi Coast/g) || []).length, 1);
  await s.close();
});

test('Get ideas: per-person daily limit counts requests, failures do not count', async () => {
  const { s, owner } = await boot({ perPerson: 2, dailyCap: 50 });
  assert.equal((await owner.act('/ideas', {})).status, 303);
  assert.equal((await owner.act('/ideas', {})).status, 303);
  const third = await owner.act('/ideas', {});
  assert.equal(third.status, 429);
  assert.match(third.text, /used your 2 idea requests/);
  await s.close();
  const f = await boot({ perPerson: 1 }, 'error');
  const bad = await f.owner.act('/ideas', {});
  assert.equal(bad.status, 502);
  assert.doesNotMatch(bad.text, /secret detail/);
  assert.match(bad.text, /did not count/);
  const left = await f.owner.get('/ideas');
  assert.match(left.text, /1 of 1<\/strong> idea requests left/);
  await f.s.close();
  const e = await boot({}, 'empty');
  assert.equal((await e.owner.act('/ideas', {})).status, 502);
  await e.s.close();
});

test('Get ideas: the group daily cap stops everyone, and Show different ideas is another request', async () => {
  const { s, log, owner } = await boot({ perPerson: 5, dailyCap: 2 });
  const sam = (await joinAs(s.base, owner, 'Sam')).client;
  const first = await owner.act('/ideas', { prompt: 'beach' });
  assert.equal(first.status, 303);
  const more = await owner.act('/ideas', { prompt: 'beach', more_from: first.location.split('/').pop() });
  assert.equal(more.status, 303);
  assert.match(JSON.stringify(log[1].body), /do not repeat\): Amalfi Coast/);
  const blocked = await sam.act('/ideas', {});
  assert.equal(blocked.status, 429);
  assert.match(blocked.text, /group has used up/);
  assert.equal(log.length, 2);
  await s.close();
});

test('Get ideas: results are private to the requester; usage page is owner-only', async () => {
  const { s, owner } = await boot({ perPerson: 5, dailyCap: 50 });
  const sam = (await joinAs(s.base, owner, 'Sam')).client;
  const r = await owner.act('/ideas', {});
  assert.equal((await sam.get(r.location)).status, 404);
  assert.equal((await sam.act(r.location + '/add', { i: '0' })).status, 404);
  assert.equal((await sam.get('/ideas/usage')).status, 404);
  const u = await owner.get('/ideas/usage');
  assert.equal(u.status, 200);
  assert.match(u.text, /1<\/strong> requests/);
  assert.match((await owner.get('/settings')).text, /Ideas usage/);
  assert.doesNotMatch((await sam.get('/settings')).text, /Ideas usage/);
  await s.close();
});

test('Saved ideas: save a whole set without adding to the list, shared with a travel partner, and removable', async () => {
  const { s, owner: rick } = await boot({ perPerson: 5, dailyCap: 10 });
  try {
    const { client: maggie } = await joinAs(s.base, rick, 'Maggie');
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    // Link Rick and Maggie.
    const mid = /<option value="([0-9a-f-]{36})">Maggie</.exec((await rick.get('/settings')).text)[1];
    await rick.act('/partner/ask', { user_id: mid });
    const from = /action="\/partner\/accept\/([0-9a-f-]{36})"/.exec((await maggie.get('/')).text)[1];
    await maggie.act('/partner/accept/' + from);

    const set = (await rick.act('/ideas', { prompt: 'beaches' })).location;
    assert.match((await rick.get(set)).text, /Save these ideas/);
    assert.equal((await maggie.get(set)).status, 404, 'not shared until saved');
    const sv = await rick.act(set + '/save');
    assert.equal(sv.location, set + '?saved=1');
    assert.match((await rick.get(sv.location)).text, /✓ Saved/);
    assert.ok(!(await rick.get('/list')).text.includes('Amalfi Coast'), 'nothing added to the list');
    // Maggie sees it under Saved ideas and can open it and add from it.
    const mi = (await maggie.get('/ideas')).text;
    assert.match(mi, /Saved ideas/);
    assert.match(mi, /beaches/);
    assert.match((await maggie.get(set)).text, /Rick asked Claude/);
    await maggie.act(set + '/add', { i: '0' });
    assert.ok((await rick.get('/list')).text.includes('Amalfi Coast'));
    // A friend who isn't the partner can't see it.
    assert.equal((await dana.get(set)).status, 404);
    assert.doesNotMatch((await dana.get('/ideas')).text, /beaches/);
    // Remove from saved.
    assert.equal((await maggie.act(set + '/unsave')).location, '/ideas?removed=1');
    assert.doesNotMatch((await rick.get('/ideas')).text, /Saved ideas/);
    assert.equal((await maggie.get(set)).status, 404);
    assert.equal((await rick.get(set)).status, 200, 'still in Rick’s recent ideas');
  } finally { await s.close(); }
});

test('new idea requests skip places Claude already suggested to this list', async () => {
  const { s, owner, log } = await boot({ perPerson: 5, dailyCap: 10 });
  try {
    await owner.act('/ideas', { prompt: '' });
    await owner.act('/ideas', { prompt: 'beaches' });
    const second = JSON.stringify(log[1].body.messages);
    assert.match(second, /Already suggested \(do not repeat\): [^"]*Amalfi Coast/);
    assert.match((await owner.get('/ideas')).text, /Claude’s suggestions/);
  } finally { await s.close(); }
});

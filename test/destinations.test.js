'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, setupOwner, joinAs, addDestination, WANT } = require('./helper');
const { parseDestination } = require('../lib/validate');

test('validation: Want to go ignores Been-there fields, Been there needs a rating', () => {
  const w = parseDestination({ name: 'Lisbon', status: 'want', stars: '5', days: '7', budget_amount: '900' });
  assert.ok(w.ok);
  assert.equal(w.values.stars, null);
  assert.equal(w.values.budget_amount, null);
  const b = parseDestination({ name: 'Lisbon', status: 'been' });
  assert.ok(!b.ok && b.errors.stars);
  const ok = parseDestination({ name: 'Lisbon', status: 'been', stars: '4', budget_amount: '$1,250', days: '8', cost_level: '2', visited_on: '2024-05-01', trip_type: 'city visit' });
  assert.ok(ok.ok);
  assert.equal(ok.values.budget_amount, 1250);
});

test('validation rejects bad input', () => {
  assert.ok(!parseDestination({ name: '', status: 'want' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'maybe' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '6' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', days: '0' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', budget_amount: '-5' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', budget_amount: '12.5' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', visited_on: '2099-01-01' }).ok);
  // month and year
  const my = parseDestination({ name: 'x', status: 'been', stars: '3', visited_month: '4', visited_year: '2024' });
  assert.ok(my.ok); assert.equal(my.values.visited_on, '2024-04-01');
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', visited_month: '4' }).ok);       // month without year
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', visited_year: '2024' }).ok);     // year without month
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', visited_month: '13', visited_year: '2024' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', visited_month: '1', visited_year: '2099' }).ok);
  assert.ok(parseDestination({ name: 'x', status: 'been', stars: '3' }).ok);                            // both empty is fine
  const nowM = new Date();
  assert.ok(parseDestination({ name: 'x', status: 'been', stars: '3', visited_month: String(nowM.getUTCMonth() + 1), visited_year: String(nowM.getUTCFullYear()) }).ok);   // this month is allowed
  assert.ok(!parseDestination({ name: 'x', status: 'been', stars: '3', visited_on: '2024-13-05' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'want', trip_type: 'hang gliding' }).ok);
  assert.ok(!parseDestination({ name: 'x'.repeat(101), status: 'want' }).ok);
  assert.ok(!parseDestination({ name: 'x', status: 'want', notes: 'n'.repeat(2001) }).ok);
});

test('add, view, edit, filter and delete a destination', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const a = await addDestination(rick, { name: 'Kyoto', city: 'Kyoto', country: 'Japan', status: 'been', stars: '5', days: '9', budget_amount: '3200', cost_level: '3', visited_on: '2024-04-02', trip_type: 'guided tour', operator: 'Intrepid Travel', notes: 'Spring!' });
    const b = await addDestination(rick, WANT('Lisbon'));
    const page = (await rick.get('/d/' + a)).text;
    assert.ok(page.includes('Kyoto') && page.includes('$3,200') && page.includes('9 days') && page.includes('April 2024') && page.includes('guided tour') && page.includes('Tour company') && page.includes('Intrepid Travel'));

    assert.ok((await rick.get('/list?status=been')).text.includes('Kyoto'));
    assert.ok(!(await rick.get('/list?status=been')).text.includes('Lisbon'));
    assert.ok((await rick.get('/list?status=want')).text.includes('Lisbon'));

    const bad = await rick.act('/d/' + a + '/edit', { name: '', status: 'been', stars: '5' });
    assert.equal(bad.status, 400);
    assert.match(bad.text, /Enter a name/);
    const ok = await rick.act('/d/' + a + '/edit', { name: 'Kyoto again', status: 'been', stars: '4', days: '10' });
    assert.equal(ok.status, 303);
    const row = (await s.db.query('SELECT name, stars, days, budget_amount FROM destinations WHERE id = $1', [a])).rows[0];
    assert.deepEqual([row.name, row.stars, row.days, row.budget_amount], ['Kyoto again', 4, 10, null]);

    const toWant = await rick.act('/d/' + a + '/edit', { name: 'Kyoto again', status: 'want', stars: '4' });
    assert.equal(toWant.status, 303);
    assert.equal((await s.db.query('SELECT stars FROM destinations WHERE id = $1', [a])).rows[0].stars, null);

    assert.equal((await rick.act('/d/' + b + '/delete')).status, 303);
    assert.equal((await rick.get('/d/' + b)).status, 404);
    assert.equal((await rick.get('/d/' + a)).status, 200);
  } finally { await s.close(); }
});

test('settings: change name, reject empty name', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    assert.equal((await rick.act('/settings', { name: '  Richard   W ' })).status, 303);
    assert.match((await rick.get('/settings')).text, /Richard W/);
    assert.equal((await rick.act('/settings', { name: '   ' })).status, 400);
  } finally { await s.close(); }
});

test('cruises, guided tours and resort stays need a company; other trip types do not', () => {
  const base = { name: 'x', status: 'want' };
  for (const [type, label] of [['ocean cruise', 'cruise line'], ['river cruise', 'cruise line'], ['guided tour', 'tour company'], ['resort or beach stay', 'resort or hotel']]) {
    const missing = parseDestination({ ...base, trip_type: type });
    assert.ok(!missing.ok && missing.errors.operator.toLowerCase().includes(label), type);
    assert.ok(!parseDestination({ ...base, trip_type: type, operator: '   ' }).ok);
    const ok = parseDestination({ ...base, trip_type: type, operator: ' Viking ' });
    assert.ok(ok.ok); assert.equal(ok.values.operator, 'Viking');
  }
  assert.ok(!parseDestination({ ...base, trip_type: 'ocean cruise', operator: 'x'.repeat(101) }).ok);
  for (const type of ['', 'road trip', 'city visit', 'self-directed tour', 'outdoor adventure']) {
    const r = parseDestination({ ...base, trip_type: type, operator: 'Ignored Co' });
    assert.ok(r.ok, type); assert.equal(r.values.operator, null);      // not kept when the trip type does not use it
  }
});

test('the company shows on pages and travels with add to my list and suggestions', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const bad = await dana.act('/add', { name: 'Danube', status: 'want', trip_type: 'river cruise' });
    assert.equal(bad.status, 400);
    assert.ok(bad.text.includes('Enter the cruise line'));
    const id = await addDestination(dana, { name: 'Danube', country: 'Austria', status: 'want', trip_type: 'river cruise', operator: 'Viking <b>River</b>' });
    const page = (await dana.get('/d/' + id)).text;
    assert.ok(page.includes('Cruise line') && page.includes('Viking &lt;b&gt;River&lt;/b&gt;') && !page.includes('<b>River'));
    assert.ok((await dana.get('/list')).text.includes('Viking'));
    assert.ok((await dana.get('/d/' + id + '/edit')).text.includes('Viking'));
    // copied by Add to my list
    const r = await rick.act('/d/' + id + '/add-to-mine');
    assert.ok((await rick.get(r.location)).text.includes('Viking'));
    // carried by a suggestion
    const { client: pat } = await joinAs(s.base, dana, 'Pat');
    const patId = new RegExp('value="u:([0-9a-f-]{36})">Pat<').exec((await dana.get('/circle')).text)[1];
    await dana.act('/d/' + id + '/suggest', { to: patId });
    const home = (await pat.get('/')).text;
    assert.ok(home.includes('Viking'));
    const sid = /\/suggestions\/([0-9a-f-]{36})\/accept/.exec(home)[1];
    const acc = await pat.act('/suggestions/' + sid + '/accept');
    assert.ok((await pat.get(acc.location)).text.includes('Viking'));
    // switching to a trip type with no company clears it
    await dana.act('/d/' + id + '/edit', { name: 'Danube', status: 'want', trip_type: 'road trip', operator: 'Viking' });
    assert.ok(!(await dana.get('/d/' + id)).text.includes('Viking'));
  } finally { await s.close(); }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, setupOwner, joinAs, addDestination } = require('./helper');

const idOf = (html, name) => {
  const m = new RegExp('<option value="([0-9a-f-]{36})">' + name + '</option>').exec(html);
  return m && m[1];
};
const destIds = (html) => [...html.matchAll(/href="\/d\/([0-9a-f-]{36})"/g)].map((m) => m[1]);

async function link(rick, maggie, maggieName = 'Maggie') {
  const id = idOf((await rick.get('/settings')).text, maggieName);
  assert.ok(id, 'Maggie can be picked');
  assert.equal((await rick.act('/partner/ask', { user_id: id })).status, 303);
  const home = (await maggie.get('/')).text;
  assert.ok(home.includes('would like to be your travel partner'));
  const from = /action="\/partner\/accept\/([0-9a-f-]{36})"/.exec(home)[1];
  const r = await maggie.act('/partner/accept/' + from);
  assert.equal(r.location, '/settings?done=linked');
}

test('travel partners share one merged list and can both change it', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: maggie } = await joinAs(s.base, rick, 'Maggie');
    const { client: dana } = await joinAs(s.base, rick, 'Dana');      // Rick's friend
    const { client: ed } = await joinAs(s.base, maggie, 'Ed');         // Maggie's friend, not in Rick's circle
    const rItaly = await addDestination(rick, { name: 'Italy', status: 'want', notes: 'Amalfi' });
    await addDestination(rick, { name: 'Alaska', status: 'want' });
    const mItaly = await addDestination(maggie, { name: 'italy', status: 'been', stars: '5', notes: 'Rome!' });
    await addDestination(maggie, { name: 'Peru', status: 'want' });
    await dana.act('/d/' + rItaly + '/comment', { body: 'Go in May' });
    await ed.act('/d/' + mItaly + '/comment', { body: 'Loved Rome too' });

    await link(rick, maggie);

    for (const c of [rick, maggie]) {
      const list = (await c.get('/list')).text;
      assert.equal(destIds(list).length, 3, 'Italy once, Alaska, Peru');
      assert.ok(list.includes('Alaska') && list.includes('Peru') && list.includes('Shared with'));
      assert.ok(list.includes('<h1>Rick &amp; Maggie’s list</h1>') || list.includes('<h1>Rick & Maggie’s list</h1>'), 'shared list title');
      assert.match((await c.get('/circle')).text, /Rick (&amp;|&) Maggie \(us\)<\/option>/);
    }
    const italy = (await rick.get('/d/' + rItaly)).text;
    assert.ok(italy.includes('Been there') && italy.includes('Amalfi') && italy.includes('Rome!'), 'further-along status wins, notes combined');
    assert.ok(italy.includes('Go in May'));
    assert.equal((await rick.get('/d/' + mItaly)).status, 404, 'the duplicate is gone');

    // Maggie can edit what Rick added.
    const alaska = /href="\/d\/([0-9a-f-]{36})"[^]*?Alaska/.exec((await maggie.get('/list')).text.split('Alaska')[0].split('href="/d/').slice(-1).map((x) => 'href="/d/' + x + 'Alaska').join(''))[1];
    assert.equal((await maggie.act('/d/' + alaska + '/edit', { name: 'Alaska', status: 'going' })).status, 303);

    // Rick's friend and Maggie's friend both see the whole shared list, named for both.
    for (const c of [dana, ed]) {
      const circle = (await c.get('/circle')).text;
      assert.ok(circle.includes('Rick &amp; Maggie') || circle.includes('Rick & Maggie'), 'shared name');
      assert.ok(circle.includes('Peru') && circle.includes('Alaska'));
    }
    // But Rick still can't see Ed's list (friends of friends stay hidden).
    await addDestination(ed, { name: 'Iceland', status: 'want' });
    assert.ok(!(await rick.get('/circle')).text.includes('Iceland'));
  } finally { await s.close(); }
});

test('stopping sharing gives each person back what they added', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: maggie } = await joinAs(s.base, rick, 'Maggie');
    await addDestination(rick, { name: 'Italy', status: 'want' });
    await addDestination(rick, { name: 'Alaska', status: 'want' });
    await addDestination(maggie, { name: 'Italy', status: 'want' });
    await addDestination(maggie, { name: 'Peru', status: 'want' });
    await link(rick, maggie);
    await addDestination(maggie, { name: 'Japan', status: 'want' });   // added while sharing
    assert.equal((await maggie.get('/partner/unlink')).status, 200);
    assert.equal((await maggie.act('/partner/unlink')).location, '/settings?done=unlinked');
    const r = (await rick.get('/list')).text, m = (await maggie.get('/list')).text;
    assert.ok(r.includes('Italy') && r.includes('Alaska') && !r.includes('Peru') && !r.includes('Japan'));
    assert.ok(m.includes('Italy') && m.includes('Peru') && m.includes('Japan') && !m.includes('Alaska'));
    assert.ok(!r.includes('Shared with') && !m.includes('Shared with'));
    assert.ok(r.includes('<h1>My list</h1>') && m.includes('<h1>My list</h1>'));
  } finally { await s.close(); }
});

test('partner rules: only someone in your circle, one partner each, and deleting an account unlinks first', async () => {
  const s = await start();
  try {
    const rick = await setupOwner(s.base);
    const { client: maggie } = await joinAs(s.base, rick, 'Maggie');
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const { client: ed } = await joinAs(s.base, maggie, 'Ed');
    // Ed is not in Rick's circle, so Rick can't ask him.
    const edId = idOf((await maggie.get('/settings')).text, 'Ed');
    assert.equal((await rick.act('/partner/ask', { user_id: edId })).location, '/settings?e=partner');
    await link(rick, maggie);
    // Dana can't take Rick as a partner now.
    assert.ok(!idOf((await dana.get('/settings')).text, 'Rick'));
    // A request can't be accepted by someone it wasn't sent to.
    const danaId = idOf((await rick.get('/people')).text, 'Dana') || '00000000-0000-0000-0000-000000000000';
    assert.equal((await ed.act('/partner/accept/' + danaId)).location, '/settings?e=partner');
    await addDestination(maggie, { name: 'Peru', status: 'want' });
    // Rick deletes his account: Maggie keeps what she added.
    await rick.act('/settings/delete');
    const m = (await maggie.get('/list')).text;
    assert.ok(m.includes('Peru') && !m.includes('Shared with'));
  } finally { await s.close(); }
});

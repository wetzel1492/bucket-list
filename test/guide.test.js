'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, setupOwner, joinAs, addDestination } = require('./helper');
const { createIdeas } = require('../lib/ideas');
const { createWebPhotos } = require('../lib/webphotos');

const GUIDE = {
  summary: 'Turquoise lakes and big peaks in the Canadian Rockies.', best_time: 'Late June to mid September.', suggested_days: '5 to 7 days',
  highlights: [{ name: 'Lake Louise', why: 'Go at sunrise.' }, { name: 'Moraine Lake', why: 'Shuttle only.' }, { name: 'Icefields Parkway', why: 'One of the great drives.' }],
  where_to_stay: 'Banff town and Jasper town.', getting_around: 'Fly to Calgary and rent a car.', tips: ['Buy a Parks Canada pass.', 'Book lodging early.'],
};
function claude(log) {
  return async (url, init) => {
    const body = JSON.parse(init.body); log.push(body);
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', name: 'travel_guide', input: GUIDE }], usage: { input_tokens: 300, output_tokens: 700 } }) };
  };
}
const wiki = (calls) => createWebPhotos({ fetchFn: async (url, init) => {
  calls.push({ url, ua: init.headers['user-agent'] });
  return { ok: true, status: 200, json: async () => ({ query: { pages: [
    { index: 2, title: 'File:Banff map.png', imageinfo: [{ mime: 'image/png', thumburl: 'https://upload.wikimedia.org/m.png', descriptionurl: 'https://commons.wikimedia.org/wiki/File:m' }] },
    { index: 1, title: 'File:Moraine Lake.jpg', imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://upload.wikimedia.org/a.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:a', extmetadata: { Artist: { value: '<a href="x">Jane Doe</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] },
    { index: 3, title: 'File:Evil.jpg', imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://evil.example/e.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:e' }] },
  ] } }) };
} });

test('Tell me more: one Claude call per place, saved and shared, with credited photos', async () => {
  const log = [], calls = [];
  const s = await start({ ideas: createIdeas({ apiKey: 'k', fetchFn: claude(log), perPerson: 3, dailyCap: 10 }), webPhotos: wiki(calls) });
  try {
    const rick = await setupOwner(s.base);
    const { client: dana } = await joinAs(s.base, rick, 'Dana');
    const banff = await addDestination(rick, { name: 'Banff National Park', country: 'Canada', status: 'want' });
    const page = (await rick.get('/d/' + banff)).text;
    assert.match(page, /Tell me more/);
    const r = await rick.act('/guide', { name: 'Banff National Park', city: '', country: 'Canada', trip_type: '', d: banff, back: '/d/' + banff });
    assert.match(r.location, /^\/guide\/[0-9a-f-]{36}\?d=/);
    assert.equal(log.length, 1);
    assert.match(log[0].messages[0].content, /Banff National Park, Canada/);
    const g = (await rick.get(r.location)).text;
    assert.match(g, /Lake Louise/);
    assert.match(g, /Parks Canada pass/);
    assert.match(g, /src="https:\/\/upload.wikimedia.org\/a.jpg"/);
    assert.match(g, /Jane Doe<\/a>, CC BY-SA 4.0, Wikimedia Commons/);
    assert.doesNotMatch(g, /m\.png|evil\.example/, 'maps and off-site images are skipped');
    // Copy highlights onto the destination.
    await rick.act(r.location.split('?')[0] + '/copy', { d: banff });
    assert.match((await rick.get('/d/' + banff)).text, /From Tell me more: Lake Louise; Moraine Lake; Icefields Parkway\./);
    // Dana (a friend) gets the saved guide: no second Claude call, and no copy button for someone else's destination.
    const dp = (await dana.get('/d/' + banff)).text;
    const link = /href="(\/guide\/[0-9a-f-]{36}\?d=[0-9a-f-]{36})"/.exec(dp)[1];
    const dg = (await dana.get(link)).text;
    assert.match(dg, /Lake Louise/);
    assert.doesNotMatch(dg, /Add these to Highlights/);
    assert.equal((await dana.act(link.split('?')[0] + '/copy', { d: banff })).status, 404);
    assert.equal((await dana.act('/guide', { name: 'banff national park ', country: 'canada' })).location.split('?')[0], r.location.split('?')[0]);
    assert.equal(log.length, 1);
    // Counts toward the shared daily limit.
    assert.match((await rick.get('/ideas')).text, /<strong>2 of 3<\/strong>/);
  } finally { await s.close(); }
});

test('Tell me more: hidden when Claude is off, and refused past the daily limit', async () => {
  const s0 = await start();
  try {
    const rick = await setupOwner(s0.base);
    const id = await addDestination(rick, { name: 'Peru', status: 'want' });
    assert.doesNotMatch((await rick.get('/d/' + id)).text, /Tell me more/);
  } finally { await s0.close(); }
  const log = [];
  const s = await start({ ideas: createIdeas({ apiKey: 'k', fetchFn: claude(log), perPerson: 1, dailyCap: 10 }) });
  try {
    const rick = await setupOwner(s.base);
    await rick.act('/guide', { name: 'Peru' });
    const r = await rick.act('/guide', { name: 'Iceland' });
    assert.equal(r.status, 429);
    assert.match(r.text, /used your 1 Claude requests/);
    assert.equal(log.length, 1);
  } finally { await s.close(); }
});

test('photos: Wikimedia gets a proper app name, long searches fall back to shorter ones, and a guide without photos tries again later', async () => {
  const seen = [];
  let fail = true;
  const webPhotos = createWebPhotos({ fetchFn: async (url, init) => {
    const q = new URL(url).searchParams.get('gsrsearch');
    seen.push({ q, ua: init.headers['user-agent'] });
    if (fail) return { ok: false, status: 403, json: async () => ({}) };
    if (q !== 'filetype:bitmap Banff') return { ok: true, status: 200, json: async () => ({ batchcomplete: true }) };
    return { ok: true, status: 200, json: async () => ({ query: { pages: [{ index: 1, title: 'File:Lake.jpg', imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://upload.wikimedia.org/l.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:l' }] }] } }) };
  } });
  const s = await start({ ideas: createIdeas({ apiKey: 'k', fetchFn: claude([]) }), webPhotos });
  try {
    const rick = await setupOwner(s.base);
    const loc = (await rick.act('/guide', { name: 'Banff', city: 'Lake Louise', country: 'Canada' })).location;
    assert.match(seen[0].ua, /MyBucketList\/1\.0 \(https:\/\/github\.com\/wetzel1492\/bucket-list/);
    assert.deepEqual(seen.map((x) => x.q), ['filetype:bitmap Banff Lake Louise Canada', 'filetype:bitmap Banff Canada', 'filetype:bitmap Banff', 'filetype:bitmap Lake Louise Canada', 'filetype:bitmap Canada']);
    assert.doesNotMatch((await rick.get(loc)).text, /upload\.wikimedia\.org\/l\.jpg/, 'just checked, so no retry yet');
    // Six hours later Wikimedia answers: the guide picks up photos when someone opens it.
    fail = false;
    await s.db.query("UPDATE guides SET photos_checked_at = now() - interval '7 hours'");
    assert.match((await rick.get(loc)).text, /upload\.wikimedia\.org\/l\.jpg/);
  } finally { await s.close(); }
});

test('photos: a trip-style name falls back to its first words, then the place', async () => {
  const seen = [];
  const webPhotos = createWebPhotos({ fetchFn: async (url) => { seen.push(new URL(url).searchParams.get('gsrsearch')); return { ok: true, status: 200, json: async () => ({ batchcomplete: true }) }; } });
  assert.deepEqual(await webPhotos.find({ name: 'Ireland Castles and Coastal Highlights', city: '', country: 'Ireland' }), []);
  assert.deepEqual(seen, ['filetype:bitmap Ireland Castles and Coastal Highlights Ireland', 'filetype:bitmap Ireland Castles and Coastal Highlights',
    'filetype:bitmap Ireland Castles', 'filetype:bitmap Ireland']);
});

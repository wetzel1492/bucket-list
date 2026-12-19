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
    // A day later Wikimedia answers: the guide picks up photos when someone opens it.
    fail = false;
    await s.db.query("UPDATE guides SET photos_checked_at = now() - interval '25 hours'");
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

const { createPexels } = require('../lib/pexels');
function pexelsFake(seen) {
  let n = 0;
  return createPexels({ apiKey: 'px-key', fetchFn: async (url, init) => {
    const q = new URL(url).searchParams.get('query');
    seen.push({ q, auth: init.headers.authorization });
    n++;
    if (/Ferris|nothing/.test(q)) return { ok: true, status: 200, json: async () => ({ photos: [] }) };
    return { ok: true, status: 200, json: async () => ({ photos: [{ id: n, url: 'https://www.pexels.com/photo/' + n + '/', photographer: 'Aoife K', photographer_url: 'https://www.pexels.com/@aoife',
      alt: 'Waves crashing below ' + q, src: { landscape: 'https://images.pexels.com/photos/' + n + '/l.jpeg' } }] }) };
  } });
}

test('Pexels: searches by the guide highlights, captions each photo, credits the photographer, and replaces old Wikimedia photos', async () => {
  const seen = [];
  const webPhotos = pexelsFake(seen);
  const s = await start({ ideas: createIdeas({ apiKey: 'k', fetchFn: claude([]) }), webPhotos });
  try {
    const rick = await setupOwner(s.base);
    const loc = (await rick.act('/guide', { name: 'Banff National Park', country: 'Canada' })).location;
    assert.equal(seen[0].auth, 'px-key');
    assert.deepEqual(seen.slice(0, 3).map((x) => x.q), ['Lake Louise Canada', 'Moraine Lake Canada', 'Icefields Parkway Canada']);
    const page = (await rick.get(loc)).text;
    assert.match(page, /src="https:\/\/images\.pexels\.com\/photos\/1\/l\.jpeg"/);
    assert.match(page, /class="cap">Waves crashing below Lake Louise Canada</);
    assert.match(page, /Photo: <a href="https:\/\/www\.pexels\.com\/@aoife"[^>]*>Aoife K<\/a> on <a href="https:\/\/www\.pexels\.com\/photo\/1\/"/);
    // A guide saved earlier with a Wikimedia photo gets Pexels photos the next time it's opened.
    await s.db.query(`UPDATE guides SET photos = '[{"thumb":"https://upload.wikimedia.org/ferris.jpg","page":"https://commons.wikimedia.org/wiki/File:f","artist":"X"}]', photos_checked_at = NULL`);
    const again = (await rick.get(loc)).text;
    assert.doesNotMatch(again, /ferris\.jpg/);
    assert.match(again, /images\.pexels\.com/);
  } finally { await s.close(); }
});

const { createPixabay } = require('../lib/pixabay');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
function pixabayFake(seen) {
  let n = 0;
  return createPixabay({ apiKey: 'pb-key', fetchFn: async (url) => {
    const u = new URL(url);
    if (u.hostname === 'cdn.pixabay.com') { seen.push({ img: url }); if (/_1280/.test(url)) return { ok: false, status: 400 }; return { ok: true, status: 200, arrayBuffer: async () => JPEG.buffer.slice(JPEG.byteOffset, JPEG.byteOffset + JPEG.length) }; }
    const q = u.searchParams.get('q');
    seen.push({ q, key: u.searchParams.get('key') });
    n++;
    const tags = q.startsWith('Lake Louise') ? 'lake louise, canada, mountains' : 'mountain, sunrise, snow';
    return { ok: true, status: 200, json: async () => ({ hits: [{ id: n, pageURL: 'https://pixabay.com/photos/x-' + n + '/', user: 'Kanenori', user_id: 4749850, tags,
      webformatURL: 'https://cdn.pixabay.com/photo/2020/01/0' + n + '/x_640.jpg', largeImageURL: 'https://cdn.pixabay.com/photo/2020/01/0' + n + '/x_1280.jpg' }] }) };
  } });
}

test('Pixabay: downloads its photos into the app, captions them, and credits Pixabay', async () => {
  const seen = [];
  const s = await start({ ideas: createIdeas({ apiKey: 'k', fetchFn: claude([]) }), webPhotos: pixabayFake(seen) });
  try {
    const rick = await setupOwner(s.base);
    const loc = (await rick.act('/guide', { name: 'Banff National Park', country: 'Canada' })).location;
    assert.equal(seen[0].key, 'pb-key');
    assert.equal(seen[0].q, 'Lake Louise Canada');
    assert.match(seen[1].img, /x_1280\.jpg$/, 'tries the large link first, unchanged');
    assert.match(seen[2].img, /x_640\.jpg$/, 'then the 640px link when the large one fails');
    const page = (await rick.get(loc)).text;
    assert.doesNotMatch(page, /cdn\.pixabay\.com/, 'never shows Pixabay links directly');
    const img = /src="(\/guide-photo\/[0-9a-f-]{36})"/.exec(page)[1];
    assert.match(page, /class="cap">Lake Louise</, 'tags match the highlight, so it is the caption');
    assert.match(page, /class="cap">Mountain, sunrise, snow</, 'otherwise the photo tags');
    assert.match(page, /Photo: <a href="https:\/\/pixabay\.com\/users\/Kanenori-4749850\/"[^>]*>Kanenori<\/a> on <a href="https:\/\/pixabay\.com\/photos\/x-1\/"[^>]*>Pixabay<\/a>/);
    const r = await fetch(s.base + img, { headers: { cookie: rick.cookie } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    assert.equal(Buffer.from(await r.arrayBuffer()).length, JPEG.length);
    assert.equal((await fetch(s.base + img)).status !== 200, true, 'signed-out people cannot load it');
  } finally { await s.close(); }
});

test('Tell me more: Add to my list from the guide page, once', async () => {
  const s = await start({ ideas: createIdeas({ apiKey: 'k', fetchFn: claude([]) }) });
  try {
    const rick = await setupOwner(s.base);
    const loc = (await rick.act('/guide', { name: 'Banff National Park', country: 'Canada' })).location;
    assert.match((await rick.get(loc)).text, /Add to my list/);
    const r = await rick.act(loc + '/add');
    assert.match(r.location, /^\/d\/[0-9a-f-]{36}$/);
    const d = (await rick.get(r.location)).text;
    assert.match(d, /Banff National Park/);
    assert.match(d, /From Tell me more: Lake Louise; Moraine Lake; Icefields Parkway\./);
    const again = (await rick.get(loc)).text;
    assert.match(again, /✓ On your list/);
    assert.doesNotMatch(again, /Add to my list/);
    assert.equal((await rick.act(loc + '/add')).location, r.location, 'no duplicate');
  } finally { await s.close(); }
});

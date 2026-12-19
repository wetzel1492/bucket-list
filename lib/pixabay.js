'use strict';
// Free photos from Pixabay (pixabay.com), searched by the guide's highlights. Needs a free API key (PIXABAY_API_KEY).
// Pixabay's rules: don't show its image links permanently (download a copy first), cache searches for 24 hours,
// and show users where the images come from. So find() downloads each photo and the app stores the bytes itself.
const { detectType } = require('./photos');
const API = 'https://pixabay.com/api/';
const STOP = /^(and|the|of|in|a|an|to|for|with|tour|trip|highlights?|coastal|classic|grand|week|weeks|days?|cruise|road|journey|adventure|escape|getaway)$/i;
const MAX_BYTES = 4 * 1024 * 1024;
const clean = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const sig = (t) => String(t || '').toLowerCase().split(/[^a-z0-9\u00c0-\u024f]+/).filter((w) => w.length > 2 && !STOP.test(w));

function createPixabay({ apiKey, fetchFn } = {}) {
  const f = fetchFn || globalThis.fetch;
  async function search(query) {
    const params = new URLSearchParams({ key: apiKey, q: query.slice(0, 100), image_type: 'photo', orientation: 'horizontal', safesearch: 'true', per_page: '5' });
    const res = await f(`${API}?${params}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('Pixabay said ' + res.status);
    const data = await res.json();
    return Array.isArray(data && data.hits) ? data.hits : [];
  }
  async function download(url) {
    const res = await f(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('Pixabay image said ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    const type = buf.length <= MAX_BYTES ? detectType(buf) : null;
    if (!type) throw new Error('Pixabay image was not a usable picture');
    return { buf, type };
  }
  // A caption: the highlight we searched for when the photo's tags match it, otherwise the photo's own tags.
  function caption(label, tags) {
    const t = sig(tags), l = sig(label);
    if (l.length && l.some((w) => t.includes(w))) return clean(label, 140);
    const words = String(tags || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 4);
    return words.length ? clean(words.join(', ').replace(/^./, (c) => c.toUpperCase()), 140) : clean(label, 140);
  }
  async function find({ name, city, country, highlights = [] }, max = 4) {
    const where = country || city || '';
    const words = String(name || '').split(/[\s,:;/&-]+/).filter((w) => w && !STOP.test(w)).slice(0, 2).join(' ');
    const tries = [
      ...highlights.slice(0, 5).map((h) => ({ q: `${h} ${where}`.trim(), label: h })),
      { q: `${name} ${where}`.trim(), label: name },
      { q: `${words} ${where}`.trim(), label: name },
      { q: where, label: where },
    ].filter((t, i, a) => t.q && a.findIndex((x) => x.q.toLowerCase() === t.q.toLowerCase()) === i);
    const out = [], used = new Set();
    let last = null;
    for (const t of tries) {
      if (out.length >= max) break;
      let hits;
      try { hits = await search(t.q); } catch (e) { last = e; continue; }
      const h = hits.find((x) => x && !used.has(x.id) && /^https:\/\/(cdn\.)?pixabay\.com\//.test(x.webformatURL || ''));
      if (!h) continue;
      used.add(h.id);
      try {
        // Pixabay's links are signed, so use them exactly as given: the large one (up to 1280px) first, then the 640px one.
        const urls = [h.largeImageURL, h.webformatURL].filter((u) => /^https:\/\/(cdn\.)?pixabay\.com\//.test(u || ''));
        let got = null, err = null;
        for (const u of urls) { try { got = await download(u); break; } catch (e) { err = e; } }
        if (!got) throw err || new Error('no Pixabay image link');
        const { buf, type } = got;
        out.push({
          source: 'pixabay', data: buf, type,
          page: /^https:\/\/pixabay\.com\//.test(h.pageURL || '') ? h.pageURL : 'https://pixabay.com/',
          artist: clean(h.user, 80) || 'Unknown',
          artist_url: h.user && h.user_id ? `https://pixabay.com/users/${encodeURIComponent(h.user)}-${Number(h.user_id)}/` : '',
          caption: caption(t.label, h.tags),
        });
      } catch (e) { last = e; }
    }
    if (!out.length && last) throw last;
    return out;
  }
  return { source: 'pixabay', find };
}
module.exports = { createPixabay };

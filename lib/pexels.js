'use strict';
// Free stock photos from Pexels (pexels.com), searched by what's in them. Needs a free API key (PEXELS_API_KEY).
// Pexels asks apps to credit the photographer and Pexels, so each photo keeps both.
const API = 'https://api.pexels.com/v1/search';
const STOP = /^(and|the|of|in|a|an|to|for|with|tour|trip|highlights?|coastal|classic|grand|week|weeks|days?|cruise|road|journey|adventure|escape|getaway)$/i;
const clean = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

function createPexels({ apiKey, fetchFn } = {}) {
  const f = fetchFn || globalThis.fetch;
  async function search(query) {
    const params = new URLSearchParams({ query: query.slice(0, 120), per_page: '6', orientation: 'landscape' });
    const res = await f(`${API}?${params}`, { headers: { authorization: apiKey }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('Pexels said ' + res.status);
    const data = await res.json();
    return Array.isArray(data && data.photos) ? data.photos : [];
  }
  // Look for photos of the guide's highlights first ("Cliffs of Moher Ireland"), then the place itself.
  async function find({ name, city, country, highlights = [] }, max = 4) {
    const where = country || city || '';
    const words = String(name || '').split(/[\s,:;/&-]+/).filter((w) => w && !STOP.test(w)).slice(0, 2).join(' ');
    const tries = [
      ...highlights.slice(0, 5).map((h) => ({ q: `${h} ${where}`.trim(), label: h })),
      { q: `${name} ${where}`.trim(), label: name },
      { q: `${words} ${where}`.trim(), label: name },
      { q: `${where} landscape`.trim(), label: where },
    ].filter((t, i, a) => t.q && a.findIndex((x) => x.q.toLowerCase() === t.q.toLowerCase()) === i);
    const out = [], used = new Set();
    let last = null;
    for (const t of tries) {
      if (out.length >= max) break;
      let photos;
      try { photos = await search(t.q); } catch (e) { last = e; continue; }
      const p = photos.find((x) => x && !used.has(x.id) && x.src && /^https:\/\/images\.pexels\.com\//.test(x.src.landscape || x.src.large || ''));
      if (!p) continue;
      used.add(p.id);
      out.push({
        source: 'pexels',
        thumb: p.src.landscape || p.src.large,
        page: /^https:\/\/www\.pexels\.com\//.test(p.url || '') ? p.url : 'https://www.pexels.com/',
        artist: clean(p.photographer, 80) || 'Unknown',
        artist_url: /^https:\/\/www\.pexels\.com\//.test(p.photographer_url || '') ? p.photographer_url : '',
        caption: clean(p.alt, 140) || clean(t.label, 140),
      });
    }
    if (!out.length && last) throw last;
    return out;
  }
  return { source: 'pexels', find };
}
module.exports = { createPexels };

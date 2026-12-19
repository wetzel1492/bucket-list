'use strict';
// A few free photos of a place from Wikimedia Commons (the photo library behind Wikipedia). No account needed.
// Each photo keeps its photographer and license so the page can credit it.
const API = 'https://commons.wikimedia.org/w/api.php';
// Wikimedia asks every app to name itself and give a way to reach its owner.
const UA = 'MyBucketList/1.0 (https://github.com/wetzel1492/bucket-list; private travel app for friends)';
const STOP = /^(and|the|of|in|a|an|to|for|with|tour|trip|highlights?|coastal|classic|grand|week|weeks|days?|cruise|road|journey|adventure|escape|getaway)$/i;
const SKIP = /\b(map|logo|flag|coat of arms|seal|diagram|chart|locator|icon|svg)\b/i;
const text = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

function createWebPhotos({ fetchFn, userAgent } = {}) {
  const f = fetchFn || globalThis.fetch;
  async function search(query, max) {
    const params = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrnamespace: '6', gsrlimit: '20',
      gsrsearch: `filetype:bitmap ${String(query).slice(0, 120)}`,
      prop: 'imageinfo', iiprop: 'url|extmetadata|mime', iiurlwidth: '960', iiextmetadatafilter: 'Artist|LicenseShortName',
    });
    const res = await f(`${API}?${params}`, { headers: { 'user-agent': userAgent || UA, 'api-user-agent': userAgent || UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('Wikimedia said ' + res.status);
    const data = await res.json();
    const pages = (data && data.query && data.query.pages) || [];
    const list = (Array.isArray(pages) ? pages : Object.values(pages)).sort((a, b) => (a.index || 0) - (b.index || 0));
    const out = [];
    for (const p of list) {
      const ii = p && p.imageinfo && p.imageinfo[0];
      if (!ii || !/^image\/(jpeg|png|webp)$/.test(ii.mime || 'image/jpeg') || SKIP.test(p.title || '')) continue;
      const thumb = ii.thumburl || ii.url;
      if (!/^https:\/\/upload\.wikimedia\.org\//.test(thumb || '') || !/^https:\/\/commons\.wikimedia\.org\//.test(ii.descriptionurl || '')) continue;
      const meta = ii.extmetadata || {};
      const caption = String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
      out.push({ source: 'wikimedia', caption, thumb, page: ii.descriptionurl, artist: text(meta.Artist && meta.Artist.value) || 'Unknown', license: text(meta.LicenseShortName && meta.LicenseShortName.value) });
      if (out.length >= max) break;
    }
    return out;
  }
  // Long searches ("Amalfi Coast Positano Italy") often find nothing, so fall back to shorter ones.
  async function find({ name, city, country }, max = 4) {
    // Idea names can be trip descriptions ("Ireland Castles and Coastal Highlights"), so also try just the first
    // couple of meaningful words, then the city, then the country.
    const words = String(name || '').split(/[\s,:;\/&-]+/).filter((w) => w && !STOP.test(w));
    const tries = [[name, city && city.toLowerCase() !== String(name).toLowerCase() ? city : '', country], [name, country], [name],
      [words.slice(0, 2).join(' ')], [city, country], [country]]
      .map((t) => t.filter(Boolean).join(' ').trim()).filter((q, i, a) => q && a.indexOf(q) === i);
    let last = null;
    for (const q of tries) {
      try { const got = await search(q, max); if (got.length) return got; } catch (e) { last = e; }
    }
    if (last) throw last;
    return [];
  }
  return { source: 'wikimedia', find };
}
module.exports = { createWebPhotos };

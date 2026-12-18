'use strict';
// A few free photos of a place from Wikimedia Commons (the photo library behind Wikipedia). No account needed.
// Each photo keeps its photographer and license so the page can credit it.
const API = 'https://commons.wikimedia.org/w/api.php';
const SKIP = /\b(map|logo|flag|coat of arms|seal|diagram|chart|locator|icon|svg)\b/i;
const text = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

function createWebPhotos({ fetchFn, userAgent } = {}) {
  const f = fetchFn || globalThis.fetch;
  async function find(query, max = 4) {
    const params = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrnamespace: '6', gsrlimit: '20',
      gsrsearch: `filetype:bitmap ${String(query).slice(0, 120)}`,
      prop: 'imageinfo', iiprop: 'url|extmetadata|mime', iiurlwidth: '900', iiextmetadatafilter: 'Artist|LicenseShortName',
    });
    const res = await f(`${API}?${params}`, { headers: { 'user-agent': userAgent || 'MyBucketList/1.0' }, signal: AbortSignal.timeout(15000) });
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
      out.push({ thumb, page: ii.descriptionurl, artist: text(meta.Artist && meta.Artist.value) || 'Unknown', license: text(meta.LicenseShortName && meta.LicenseShortName.value) });
      if (out.length >= max) break;
    }
    return out;
  }
  return { find };
}
module.exports = { createWebPhotos };

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BYTES = 6 * 1024 * 1024;        // the phone shrinks photos first; this is only a safety cap
const PER_DESTINATION = 10;
const PER_PERSON = 300;

// Decide what a file really is from its first bytes, never from what the sender claims.
function detectType(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

function createStore(dir) {
  const enabled = Boolean(dir);
  if (enabled) fs.mkdirSync(dir, { recursive: true });
  const safe = (name) => /^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(name) ? path.join(dir, name) : null;
  return {
    enabled,
    async save(buf, type) {
      const name = crypto.randomUUID() + EXT[type];
      await fs.promises.writeFile(path.join(dir, name), buf, { flag: 'wx', mode: 0o600 });
      return name;
    },
    async read(name) { const f = safe(name); return f ? fs.promises.readFile(f) : null; },
    async remove(names) {
      for (const n of names) { const f = safe(n); if (f) await fs.promises.unlink(f).catch(() => {}); }
    },
  };
}

module.exports = { detectType, createStore, MAX_BYTES, PER_DESTINATION, PER_PERSON };

'use strict';
const crypto = require('crypto');
const { createPgDb, migrate } = require('./lib/db');
const { createApp } = require('./lib/app');
const { createIdeas } = require('./lib/ideas');
const { createMailer } = require('./lib/mailer');
const { createWebPhotos } = require('./lib/webphotos');
const { createPexels } = require('./lib/pexels');
const { createPixabay } = require('./lib/pixabay');

// A setting from Render: an environment variable, or a Render "Secret File" of the same name (kept in /etc/secrets).
function setting(name) {
  if (process.env[name]) return process.env[name].trim();
  try { return require('fs').readFileSync('/etc/secrets/' + name, 'utf8').trim(); } catch (e) { return ''; }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is not set. Add a database in Render, or set it for local testing.'); process.exit(1); }
  let secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    secret = crypto.randomBytes(32).toString('hex');
    console.warn('SESSION_SECRET is missing or short; using a temporary one for this run.');
  }
  const db = createPgDb(url);
  await migrate(db);
  const setupCode = process.env.SETUP_CODE || '';
  if (!setupCode) console.warn('SETUP_CODE is not set. First-time setup is disabled until you set it.');
  const ideas = createIdeas({
    apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.IDEAS_MODEL,
    perPerson: process.env.IDEAS_PER_PERSON_PER_DAY, dailyCap: process.env.IDEAS_DAILY_CAP,
    timezone: process.env.IDEAS_TIMEZONE, priceIn: process.env.IDEAS_PRICE_IN, priceOut: process.env.IDEAS_PRICE_OUT,
  });
  if (!ideas.enabled) console.warn('ANTHROPIC_API_KEY is not set, so Get ideas is off.');
  const mailer = createMailer({ apiKey: process.env.RESEND_API_KEY, from: process.env.MAIL_FROM });
  if (!mailer.enabled) console.warn('RESEND_API_KEY or MAIL_FROM is not set, so the weekly email is off.');
  const cronSecret = process.env.CRON_SECRET || '';
  const publicUrl = process.env.PUBLIC_URL || '';
  const app = createApp({ db, secret, setupCode, publicUrl, secureCookies: process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER), uploadDir: process.env.UPLOAD_DIR || '', ideas, mailer, cronSecret, webPhotos: setting('PIXABAY_API_KEY') ? createPixabay({ apiKey: setting('PIXABAY_API_KEY') })
    : process.env.PEXELS_API_KEY ? createPexels({ apiKey: process.env.PEXELS_API_KEY }) : createWebPhotos() });
  if (!process.env.UPLOAD_DIR) console.warn('UPLOAD_DIR is not set, so photo uploads are off. Set it to a persistent disk folder to turn them on.');
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log('Bucket List listening on ' + port));
  const stop = () => { app.close(() => db.close().finally(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
main().catch((e) => { console.error('Failed to start:', e.message); process.exit(1); });

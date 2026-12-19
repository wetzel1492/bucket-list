'use strict';
// Thin database layer. Production uses the pg package; tests may use an in-process Postgres (pglite).
// Both expose: query(text, params) -> { rows } and tx(fn) where fn receives { query }.
const { Pool } = require('pg');

function createPgDb(url) {
  let host = '';
  try { host = new URL(url).hostname; } catch (_) { /* keep empty */ }
  // Render's outside address ends in .render.com and needs SSL; its inside address does not.
  const ssl = process.env.DATABASE_SSL === 'true' || host.endsWith('.render.com') ? { rejectUnauthorized: false } : undefined;
  const pool = new Pool({ connectionString: url, ssl, max: 5 });
  pool.on('error', (e) => console.error('db pool error:', e.message));
  return {
    query: (text, params) => pool.query(text, params),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn({ query: (t, p) => c.query(t, p) });
        await c.query('COMMIT');
        return out;
      } catch (e) {
        try { await c.query('ROLLBACK'); } catch (_) { /* ignore */ }
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPgliteDb() {
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  await db.waitReady;
  // pglite runs one statement per query() with parameters; exec() allows several without parameters.
  const run = (h) => (text, params) => (params && params.length
    ? h.query(text, params)
    : h.exec(text).then((r) => ({ rows: (r[r.length - 1] || {}).rows || [] })));
  return {
    query: run(db),
    tx: (fn) => db.transaction((t) => fn({ query: run(t) })),
    close: () => db.close(),
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_visit_at timestamptz,
  welcomed boolean NOT NULL DEFAULT false,
  removed_at timestamptz
);
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  inviter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by uuid REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at timestamptz
);
CREATE INDEX IF NOT EXISTS invites_inviter_idx ON invites(inviter_id);
ALTER TABLE invites ADD COLUMN IF NOT EXISTS for_name text;
CREATE TABLE IF NOT EXISTS destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  city text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('want','going','been')),
  trip_type text,
  notes text NOT NULL DEFAULT '',
  stars integer CHECK (stars BETWEEN 1 AND 5),
  days integer CHECK (days BETWEEN 1 AND 999),
  budget_amount integer CHECK (budget_amount >= 0),
  currency text NOT NULL DEFAULT 'USD',
  cost_level integer CHECK (cost_level BETWEEN 1 AND 5),
  visited_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS destinations_owner_idx ON destinations(owner_id);

CREATE TABLE IF NOT EXISTS groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS groups_creator_idx ON groups(creator_id);
CREATE TABLE IF NOT EXISTS group_members (
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending','active')),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user_idx ON group_members(user_id);
ALTER TABLE invites ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES groups(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id uuid NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comments_dest_idx ON comments(destination_id);
CREATE TABLE IF NOT EXISTS visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id uuid NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  cost_level integer CHECK (cost_level BETWEEN 1 AND 5),
  budget_amount integer CHECK (budget_amount >= 0),
  comment text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (destination_id, user_id)
);
CREATE INDEX IF NOT EXISTS visits_dest_idx ON visits(destination_id);
CREATE TABLE IF NOT EXISTS photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id uuid NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  uploader_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file text NOT NULL,
  content_type text NOT NULL,
  bytes integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS photos_dest_idx ON photos(destination_id);
CREATE INDEX IF NOT EXISTS photos_uploader_idx ON photos(uploader_id);
CREATE TABLE IF NOT EXISTS suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_user uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_destination_id uuid REFERENCES destinations(id) ON DELETE SET NULL,
  name text NOT NULL,
  city text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  trip_type text,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS suggestions_to_idx ON suggestions(to_user, status);
CREATE UNIQUE INDEX IF NOT EXISTS suggestions_pending_uq
  ON suggestions (from_user, to_user, lower(name), lower(city), lower(country)) WHERE status = 'pending';
ALTER TABLE destinations ADD COLUMN IF NOT EXISTS operator text;
ALTER TABLE destinations DROP CONSTRAINT IF EXISTS destinations_status_check;
ALTER TABLE destinations ADD CONSTRAINT destinations_status_check CHECK (status IN ('want','going','been'));
ALTER TABLE suggestions ADD COLUMN IF NOT EXISTS operator text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS home_tip_done boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS list_owner_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE destinations ADD COLUMN IF NOT EXISTS added_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE destinations ADD COLUMN IF NOT EXISTS also_added_by uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS partner_requests (
  from_user uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  to_user uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS signin_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS idea_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prompt text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','failed')),
  model text,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_usd numeric(10,5) NOT NULL DEFAULT 0,
  ideas jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idea_requests_user_idx ON idea_requests(user_id, created_at);
ALTER TABLE idea_requests ADD COLUMN IF NOT EXISTS saved_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE idea_requests ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'ideas';
CREATE TABLE IF NOT EXISTS guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  place_key text NOT NULL UNIQUE,
  name text NOT NULL,
  city text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  content jsonb NOT NULL,
  photos jsonb NOT NULL DEFAULT '[]',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE guides ADD COLUMN IF NOT EXISTS photos_checked_at timestamptz;
UPDATE guides SET photos_checked_at = NULL WHERE photos = '[]'::jsonb;
CREATE TABLE IF NOT EXISTS guide_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guide_id uuid NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  content_type text NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guide_photos_guide_idx ON guide_photos(guide_id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS weekly_email boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_token text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_digest_at timestamptz;
ALTER TABLE idea_requests ADD COLUMN IF NOT EXISTS saved_list uuid REFERENCES users(id) ON DELETE SET NULL;
`;

async function migrate(db) {
  await db.tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(7001)');
    await t.query(SCHEMA);
  });
}

module.exports = { createPgDb, createPgliteDb, migrate };

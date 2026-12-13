'use strict';

// The ids of everyone in a person's circle (not including themselves).
async function circleIds(q, userId) {
  const r = await q.query(
    `SELECT u.id FROM users u
      WHERE u.removed_at IS NULL AND u.id <> $1 AND (
            u.invited_by = $1
         OR u.id = (SELECT invited_by FROM users WHERE id = $1)
         OR u.id IN (SELECT gm2.user_id
                       FROM group_members gm1
                       JOIN group_members gm2 ON gm1.group_id = gm2.group_id
                      WHERE gm1.user_id = $1 AND gm1.status = 'active' AND gm2.status = 'active'))`,
    [userId]);
  return new Set(r.rows.map((x) => x.id));
}

// Build "$2, $3, ..." placeholders for a list of ids.
function placeholders(count, start) {
  return Array.from({ length: count }, (_, i) => '$' + (start + i)).join(', ');
}

module.exports = { circleIds, placeholders };

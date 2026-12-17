'use strict';
// One place that decides who may see or change what.
// A person can see a list (and what is on it) if it is their own, or if its owner is in their circle.
// The circle is computed in lib/circle.js: people they invited, the person who invited them,
// and people who share a group with them. Friends of friends are never in it.
function canView(viewerId, ownerId, circle) {
  if (!viewerId || !ownerId) return false;
  if (viewerId === ownerId) return true;
  return Boolean(circle && circle.has(ownerId));
}
function canEdit(viewerId, ownerId) {
  return Boolean(viewerId) && viewerId === ownerId;
}
module.exports = { canView, canEdit };

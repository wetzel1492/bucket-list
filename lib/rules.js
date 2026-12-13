'use strict';
// One place that decides who may see or change what.
// Stage 1: only the owner sees a destination. Stage 2 will widen canView to a person's circle,
// and the tests that try to read across lists will keep running against this same function.
function canView(viewerId, ownerId) {
  return Boolean(viewerId) && viewerId === ownerId;
}
function canEdit(viewerId, ownerId) {
  return Boolean(viewerId) && viewerId === ownerId;
}
module.exports = { canView, canEdit };

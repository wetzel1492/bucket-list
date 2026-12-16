'use strict';
const TRIP_TYPES = [
  'self-directed tour', 'guided tour', 'river cruise', 'ocean cruise',
  'road trip', 'resort or beach stay', 'outdoor adventure', 'city visit',
];
const clean = (v, max) => String(v === undefined || v === null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max + 1);

function intOrNull(v, min, max, label, errors, key) {
  const s = String(v === undefined || v === null ? '' : v).replace(/[$,\s]/g, '');
  if (s === '') return null;
  if (!/^\d{1,9}$/.test(s)) { errors[key] = `${label} must be a whole number.`; return null; }
  const n = Number(s);
  if (n < min || n > max) { errors[key] = `${label} must be between ${min} and ${max}.`; return null; }
  return n;
}

function parseDestination(body) {
  const errors = {};
  const name = clean(body.name, 100);
  const city = clean(body.city, 80);
  const country = clean(body.country, 80);
  const notes = clean(body.notes, 2000);
  const status = ['want', 'going', 'been'].includes(body.status) ? body.status : '';
  const trip = clean(body.trip_type, 40);
  const operator = clean(body.operator, 100);

  if (!name) errors.name = 'Enter where the destination is.';
  else if (name.length > 100) errors.name = 'Keep the name under 100 characters.';
  if (city.length > 80) errors.city = 'Keep the city under 80 characters.';
  if (country.length > 80) errors.country = 'Keep the country under 80 characters.';
  if (notes.length > 2000) errors.notes = 'Keep notes under 2,000 characters.';
  if (!status) errors.status = 'Choose Want to go, Going or Been there.';
  if (trip && !TRIP_TYPES.includes(trip)) errors.trip_type = 'Choose a trip type from the list.';

  const needsOperator = Object.prototype.hasOwnProperty.call(OPERATOR_LABELS, trip);
  // For "Want to go" the company is optional: you often don't know it yet.
  if (needsOperator && !operator && status !== 'want') errors.operator = `Enter the ${OPERATOR_LABELS[trip].toLowerCase()} for this ${trip}.`;
  if (operator.length > 100) errors.operator = 'Keep this under 100 characters.';

  const v = {
    name, city, country, notes, status,
    trip_type: trip || null,
    operator: needsOperator && operator ? operator : null,
    stars: null, days: null, budget_amount: null, cost_level: null, visited_on: null,
  };

  if (status === 'been') {
    const stars = intOrNull(body.stars, 1, 5, 'Rating', errors, 'stars');
    if (stars === null && !errors.stars) errors.stars = 'Choose a rating from 1 to 5 stars.';
    v.stars = stars;
    v.days = intOrNull(body.days, 1, 999, 'Trip length', errors, 'days');
    v.budget_amount = intOrNull(body.budget_amount, 0, 10000000, 'Budget', errors, 'budget_amount');
    v.cost_level = intOrNull(body.cost_level, 1, 5, 'Cost level', errors, 'cost_level');
  }
  // "When did you go / are you going?" is a month and a year. (An old-style full date is still accepted and kept as its month.)
  // A trip you are going on can be in the future; one you have been on cannot.
  if (status === 'been' || status === 'going') {
    let year = clean(body.visited_year, 4), month = clean(body.visited_month, 2);
    const legacy = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(clean(body.visited_on, 10));
    if (!year && !month && legacy) { year = legacy[1]; month = legacy[2]; }
    if (year || month) {
      const y = Number(year), m = Number(month);
      const now = new Date();
      if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || m < 1 || m > 12 || y < 1900) {
        errors.visited_on = 'Choose both a month and a year, or leave both empty.';
      } else if (status === 'been' && y * 12 + m > now.getUTCFullYear() * 12 + now.getUTCMonth() + 1) {
        errors.visited_on = 'That month is in the future.';
      } else if (y > now.getUTCFullYear() + 10) {
        errors.visited_on = 'That year is too far away.';
      } else {
        v.visited_on = `${year}-${String(m).padStart(2, '0')}-01`;
      }
    }
  }
  return { ok: Object.keys(errors).length === 0, values: v, errors };
}

function cleanName(v) {
  return clean(v, 40).replace(/\s+/g, ' ');
}

// Trip types that need to say who runs them, and what to call that on the form.
const OPERATOR_LABELS = {
  'ocean cruise': 'Cruise line',
  'river cruise': 'Cruise line',
  'guided tour': 'Tour company',
  'resort or beach stay': 'Resort or hotel',
};

module.exports = { parseDestination, cleanName, TRIP_TYPES, OPERATOR_LABELS };

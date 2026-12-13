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
  const status = body.status === 'been' ? 'been' : body.status === 'want' ? 'want' : '';
  const trip = clean(body.trip_type, 40);

  if (!name) errors.name = 'Enter a name for the destination.';
  else if (name.length > 100) errors.name = 'Keep the name under 100 characters.';
  if (city.length > 80) errors.city = 'Keep the city under 80 characters.';
  if (country.length > 80) errors.country = 'Keep the country under 80 characters.';
  if (notes.length > 2000) errors.notes = 'Keep notes under 2,000 characters.';
  if (!status) errors.status = 'Choose Want to go or Been there.';
  if (trip && !TRIP_TYPES.includes(trip)) errors.trip_type = 'Choose a trip type from the list.';

  const v = {
    name, city, country, notes, status,
    trip_type: trip || null,
    stars: null, days: null, budget_amount: null, cost_level: null, visited_on: null,
  };

  if (status === 'been') {
    const stars = intOrNull(body.stars, 1, 5, 'Rating', errors, 'stars');
    if (stars === null && !errors.stars) errors.stars = 'Choose a rating from 1 to 5 stars.';
    v.stars = stars;
    v.days = intOrNull(body.days, 1, 999, 'Trip length', errors, 'days');
    v.budget_amount = intOrNull(body.budget_amount, 0, 10000000, 'Budget', errors, 'budget_amount');
    v.cost_level = intOrNull(body.cost_level, 1, 5, 'Cost level', errors, 'cost_level');
    const d = clean(body.visited_on, 10);
    if (d) {
      const ok = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) &&
        new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
      if (!ok) errors.visited_on = 'Enter the date as year-month-day.';
      else if (Date.parse(d + 'T00:00:00Z') > Date.now() + 2 * 86400000) errors.visited_on = 'That date is in the future.';
      else v.visited_on = d;
    }
  }
  return { ok: Object.keys(errors).length === 0, values: v, errors };
}

function cleanName(v) {
  return clean(v, 40).replace(/\s+/g, ' ');
}

module.exports = { parseDestination, cleanName, TRIP_TYPES };

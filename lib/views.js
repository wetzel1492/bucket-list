'use strict';
const { html, raw } = require('./html');
const { TRIP_TYPES } = require('./validate');

const TABS = [
  ['home', 'Home', '/'],
  ['list', 'My list', '/list'],
  ['add', 'Add', '/add'],
  ['people', 'People', '/people'],
];

const stars = (n) => (n ? html`<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>` : '');
const cost = (n) => (n ? html`<span class="cost" aria-label="cost level ${n} of 5">${'$'.repeat(n)}</span>` : '');
const money = (n) => `$${Number(n).toLocaleString('en-US')}`;
const place = (d) => [d.city, d.country].filter(Boolean).join(', ');
const statusLabel = (s) => (s === 'been' ? 'Been there' : 'Want to go');
const initial = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();

function layout({ title, user, active, body, csrf }) {
  const nav = user ? html`<nav class="tabs" aria-label="Main">${TABS.map(([key, label, href]) =>
    html`<a href="${href}" class="${key === active ? 'on' : ''}"${key === active ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav>` : '';
  const top = user ? html`<header class="top"><a class="brand" href="/">Bucket List</a>
    <a class="avatar" href="/settings" aria-label="Settings and profile">${initial(user.name)}</a></header>`
    : html`<header class="top"><span class="brand">Bucket List</span></header>`;
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title} · Bucket List</title>
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#1F7A6D">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Bucket List">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="icon" href="/icon-192.png">
<link rel="stylesheet" href="/style.css"></head>
<body class="${user ? 'in' : 'out'}">${top}<main>${body}</main>${nav}<script src="/app.js" defer></script></body></html>`;
}

const csrfField = (csrf) => html`<input type="hidden" name="_csrf" value="${csrf}">`;
const fieldErr = (errors, k) => (errors && errors[k] ? html`<p class="err" role="alert">${errors[k]}</p>` : '');

function messagePage({ title, heading, text, user, active, link }) {
  return layout({ title, user, active, body: html`<h1>${heading}</h1><p>${text}</p>${link ? html`<p><a class="btn" href="${link[0]}">${link[1]}</a></p>` : ''}` });
}

function signedOutPage() {
  return layout({ title: 'Invite only', body: html`
<h1>This is a private app</h1>
<p>Bucket List is invite-only. To join, ask the friend who invited you to send you a new invite link, then tap it.</p>
<p class="muted">If you were already a member and cleared your browser or changed phones, ask the person who invited you for a fresh link.</p>` });
}

function invalidInvitePage() {
  return layout({ title: 'Link expired', body: html`
<h1>This link has expired</h1>
<div class="card"><p>Invite links work once and expire after 7 days. This one has either been used or has run out.</p>
<p>Ask the friend who invited you to send you a new link. Nothing else is needed from you.</p></div>` });
}

function joinPage({ inviterName, token, csrf, error, name }) {
  return layout({ title: 'You\'re invited', body: html`
<h1>${inviterName} invited you</h1>
<p>Bucket List is a small private place where friends keep a travel bucket list: places they want to go and places they have been.</p>
<form method="post" action="/join/${token}" class="card">
  <label for="name">Your first name</label>
  <input id="name" name="name" maxlength="40" required autocomplete="given-name" value="${name || ''}">
  ${error ? html`<p class="err" role="alert">${error}</p>` : ''}
  <button class="btn" type="submit">Join ${inviterName}'s circle</button>
</form>
<p class="muted">You stay signed in on this phone for 90 days. There is no password to remember.</p>` });
}

function setupPage({ error, enabled, name }) {
  return layout({ title: 'First-time setup', body: html`
<h1>First-time setup</h1>
${enabled ? html`<p>Create the first account. You will need the setup code you saved in Render as <strong>SETUP_CODE</strong>.</p>
<form method="post" action="/setup" class="card">
  <label for="name">Your first name</label>
  <input id="name" name="name" maxlength="40" required value="${name || ''}">
  <label for="code">Setup code</label>
  <input id="code" name="code" type="password" required autocomplete="off">
  ${error ? html`<p class="err" role="alert">${error}</p>` : ''}
  <button class="btn" type="submit">Create my account</button>
</form>` : html`<p>Setup is not turned on. Set the <strong>SETUP_CODE</strong> setting in Render, then reload this page.</p>`}` });
}

function homePage({ user, inviterName, count, csrf }) {
  return layout({ title: 'Home', user, active: 'home', body: html`
<h1>${inviterName ? html`${inviterName} invited you.` : html`Welcome, ${user.name}.`}</h1>
<p class="lead">Start your own bucket list, and see your friends’ lists.</p>
<div class="card">
  <p>Keep one list of places you want to go and places you have been. Add a rating and what the trip cost if you like. Only people you invite, and the person who invited you, can ever see it.</p>
  <p><a class="btn" href="/add">Add a destination to your list</a></p>
  ${count ? html`<p><a class="btn secondary" href="/list">See my list (${count})</a></p>` : ''}
</div>
<div class="card">
  <h2>Invite a friend</h2>
  <p>Send a private link by text. It works once and expires after 7 days.</p>
  <p><a class="btn secondary" href="/people">Invite a friend</a></p>
</div>
<div class="card soon"><h2>Coming next</h2><p>My circle: seeing your friends’ lists, comments and photos.</p></div>
<p class="muted">Tip: on an iPhone, tap Share, then Add to Home Screen, to put this app on your home screen.</p>` });
}

function listPage({ user, items, filter }) {
  const tab = (key, label) => html`<a href="/list${key === 'all' ? '' : '?status=' + key}" class="chip ${filter === key ? 'on' : ''}">${label}</a>`;
  return layout({ title: 'My list', user, active: 'list', body: html`
<h1>My list</h1>
<div class="chips" role="group" aria-label="Filter">${tab('all', 'All')}${tab('want', 'Want to go')}${tab('been', 'Been there')}</div>
${items.length ? items.map((d) => html`
<a class="card dest" href="/d/${d.id}">
  <span class="dest-name">${d.name}</span>
  <span class="tag ${d.status}">${statusLabel(d.status)}</span>
  <span class="muted line">${place(d)}${d.trip_type ? html`${place(d) ? ' · ' : ''}${d.trip_type}` : ''}</span>
  ${d.status === 'been' ? html`<span class="line">${stars(d.stars)} ${cost(d.cost_level)}</span>` : ''}
</a>`) : html`<div class="card"><p>${filter === 'all' ? 'Your list is empty. Add the first destination you dream about, or one you have already visited.' : 'Nothing here yet.'}</p>
<p><a class="btn" href="/add">Add a destination</a></p></div>`}
<p><a class="btn" href="/add">Add a destination</a></p>` });
}

function destinationPage({ user, d, csrf }) {
  return layout({ title: d.name, user, active: 'list', body: html`
<p><a href="/list">← My list</a></p>
<h1>${d.name}</h1>
<p><span class="tag ${d.status}">${statusLabel(d.status)}</span> <span class="muted">${place(d)}</span></p>
<div class="card">
  ${d.trip_type ? html`<p><strong>Trip type:</strong> ${d.trip_type}</p>` : ''}
  ${d.status === 'been' ? html`
    <p><strong>Did you like it?</strong> ${stars(d.stars)}</p>
    ${d.days ? html`<p><strong>Trip length:</strong> ${d.days} ${d.days === 1 ? 'day' : 'days'}</p>` : ''}
    ${d.budget_amount !== null || d.cost_level ? html`<p><strong>Cost per person:</strong> ${d.budget_amount !== null ? money(d.budget_amount) : ''} ${cost(d.cost_level)}</p>` : ''}
    ${d.visited_on ? html`<p><strong>Date visited:</strong> ${String(d.visited_on).slice(0, 10)}</p>` : ''}` : ''}
  ${d.notes ? html`<p class="notes">${d.notes}</p>` : html`<p class="muted">No notes yet.</p>`}
</div>
<p><a class="btn" href="/d/${d.id}/edit">Edit destination</a> <a class="btn danger" href="/d/${d.id}/delete">Delete destination</a></p>` });
}

function radio(name, value, label, checked, extra) {
  return html`<label class="radio"><input type="radio" name="${name}" value="${value}"${checked ? raw(' checked') : ''}${extra ? raw(' ' + extra) : ''}> ${label}</label>`;
}

function formPage({ user, v, errors, csrf, action, title, submitLabel, cancel }) {
  v = v || { status: 'want' };
  const been = v.status === 'been';
  return layout({ title, user, active: action === '/add' ? 'add' : 'list', body: html`
<h1>${title}</h1>
${errors && Object.keys(errors).length ? html`<p class="err" role="alert">Please fix the items marked below.</p>` : ''}
<form method="post" action="${action}" class="card form" novalidate>
  ${csrfField(csrf)}
  <label for="name">Destination</label>
  <input id="name" name="name" maxlength="100" required value="${v.name || ''}" placeholder="For example: Lisbon">
  ${fieldErr(errors, 'name')}
  <div class="two">
    <div><label for="city">City</label><input id="city" name="city" maxlength="80" value="${v.city || ''}"></div>
    <div><label for="country">Country</label><input id="country" name="country" maxlength="80" value="${v.country || ''}"></div>
  </div>
  ${fieldErr(errors, 'city')}${fieldErr(errors, 'country')}
  <fieldset class="radios"><legend>Status</legend>
    ${radio('status', 'want', 'Want to go', !been, 'class="js-status"')}
    ${radio('status', 'been', 'Been there', been, 'class="js-status"')}
  </fieldset>
  ${fieldErr(errors, 'status')}
  <label for="trip_type">Type of trip</label>
  <select id="trip_type" name="trip_type"><option value="">Not chosen</option>
    ${TRIP_TYPES.map((t) => html`<option value="${t}"${v.trip_type === t ? raw(' selected') : ''}>${t}</option>`)}</select>
  ${fieldErr(errors, 'trip_type')}
  <div id="been-fields"${been ? '' : raw(' hidden')}>
    <fieldset class="radios five"><legend>Did you like it?</legend>
      ${[1, 2, 3, 4, 5].map((n) => radio('stars', n, `${n} ★`, Number(v.stars) === n))}
    </fieldset>
    ${fieldErr(errors, 'stars')}
    <div class="two">
      <div><label for="days">Trip length (days)</label><input id="days" name="days" inputmode="numeric" value="${v.days || ''}"></div>
      <div><label for="budget_amount">Cost per person (dollars)</label><input id="budget_amount" name="budget_amount" inputmode="numeric" value="${v.budget_amount ?? ''}" placeholder="Optional"></div>
    </div>
    ${fieldErr(errors, 'days')}${fieldErr(errors, 'budget_amount')}
    <label for="cost_level">Cost level</label>
    <select id="cost_level" name="cost_level"><option value="">Not chosen</option>
      ${[1, 2, 3, 4, 5].map((n) => html`<option value="${n}"${Number(v.cost_level) === n ? raw(' selected') : ''}>${'$'.repeat(n)}</option>`)}</select>
    ${fieldErr(errors, 'cost_level')}
    <label for="visited_on">Date visited (optional)</label>
    <input id="visited_on" name="visited_on" type="date" value="${v.visited_on ? String(v.visited_on).slice(0, 10) : ''}">
    ${fieldErr(errors, 'visited_on')}
  </div>
  <label for="notes">Notes</label>
  <textarea id="notes" name="notes" rows="4" maxlength="2000">${v.notes || ''}</textarea>
  ${fieldErr(errors, 'notes')}
  <p><button class="btn" type="submit">${submitLabel}</button> <a class="btn secondary" href="${cancel}">Cancel</a></p>
</form>` });
}

function confirmDeletePage({ user, d, csrf }) {
  return layout({ title: 'Delete destination', user, active: 'list', body: html`
<h1>Delete ${d.name}?</h1>
<div class="card"><p>This removes the destination, and later its comments and photos, for good. It cannot be undone.</p>
<form method="post" action="/d/${d.id}/delete">${csrfField(csrf)}
<button class="btn danger" type="submit">Yes, delete it</button> <a class="btn secondary" href="/d/${d.id}">Keep it</a></form></div>` });
}

function peoplePage({ user, inviter, invited, pending, used, cap, csrf, notice, error }) {
  return layout({ title: 'People', user, active: 'people', body: html`
<h1>People</h1>
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}${error ? html`<p class="err" role="alert">${error}</p>` : ''}
<div class="card">
  <h2>Invite a friend</h2>
  <p>Make a private link and send it by text. Each link works once and expires after 7 days. You have used ${used} of ${cap} invites.</p>
  <form method="post" action="/people/invite">${csrfField(csrf)}<button class="btn" type="submit">Make an invite link</button></form>
</div>
${pending.length ? html`<div class="card"><h2>Waiting to be used</h2>${pending.map((p) => html`
  <form method="post" action="/people/invite/${p.id}/cancel" class="row">${csrfField(csrf)}
    <span>Link made ${String(p.created_at.toISOString ? p.created_at.toISOString() : p.created_at).slice(0, 10)}, expires ${String(p.expires_at.toISOString ? p.expires_at.toISOString() : p.expires_at).slice(0, 10)}</span>
    <button class="btn small secondary" type="submit">Cancel link</button></form>`)}</div>` : ''}
<div class="card"><h2>People you invited</h2>
${invited.length ? invited.map((p) => html`<div class="row"><span>${p.name}</span><a class="btn small danger" href="/people/remove/${p.id}">Remove</a></div>`)
    : html`<p class="muted">No one yet.</p>`}</div>
<div class="card"><h2>Who invited you</h2>${inviter ? html`<p>${inviter.name}</p>` : html`<p class="muted">You started this circle.</p>`}</div>` });
}

function inviteCreatedPage({ user, url, csrf, expires }) {
  return layout({ title: 'Invite link', user, active: 'people', body: html`
<h1>Your invite link</h1>
<div class="card">
  <p>Send this link to one friend. It works once and expires on ${expires}. For safety it is shown only now.</p>
  <label for="link">Link</label>
  <input id="link" readonly value="${url}">
  <p><button class="btn" type="button" data-copy="#link">Copy link</button>
  <button class="btn secondary" type="button" data-share="#link" hidden>Share by text…</button>
  <span class="muted" id="copied" role="status"></span></p>
</div>
<p><a href="/people">← Back to People</a></p>` });
}

function confirmRemovePage({ user, person, csrf }) {
  return layout({ title: 'Remove person', user, active: 'people', body: html`
<h1>Remove ${person.name}?</h1>
<div class="card"><p>${person.name} will lose access to the app. The people ${person.name} invited keep their own lists. You can invite ${person.name} again later with a new link.</p>
<form method="post" action="/people/remove/${person.id}">${csrfField(csrf)}
<button class="btn danger" type="submit">Yes, remove ${person.name}</button> <a class="btn secondary" href="/people">Keep ${person.name}</a></form></div>` });
}

function settingsPage({ user, csrf, notice, error }) {
  return layout({ title: 'Settings', user, active: '', body: html`
<h1>Profile and settings</h1>
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}${error ? html`<p class="err" role="alert">${error}</p>` : ''}
<form method="post" action="/settings" class="card">${csrfField(csrf)}
  <label for="name">Your name</label><input id="name" name="name" maxlength="40" required value="${user.name}">
  <p><button class="btn" type="submit">Save name</button></p></form>
<div class="card"><h2>Sign out</h2><p>You will need a new invite link from your inviter to sign back in on this phone.</p>
  <form method="post" action="/logout">${csrfField(csrf)}<button class="btn secondary" type="submit">Sign out</button></form></div>
<div class="card"><h2>Delete my account</h2><p>Removes your list and everything you added. The people you invited keep their own lists.</p>
  <p><a class="btn danger" href="/settings/delete">Delete my account…</a></p></div>` });
}

function confirmDeleteAccountPage({ user, csrf }) {
  return layout({ title: 'Delete account', user, active: '', body: html`
<h1>Delete your account?</h1>
<div class="card"><p>This permanently deletes your list, your destinations, and your invite links. The people you invited keep their own lists as their own circle. This cannot be undone.</p>
<form method="post" action="/settings/delete">${csrfField(csrf)}
<button class="btn danger" type="submit">Yes, delete my account</button> <a class="btn secondary" href="/settings">Cancel</a></form></div>` });
}

module.exports = {
  layout, messagePage, signedOutPage, invalidInvitePage, joinPage, setupPage, homePage, listPage,
  destinationPage, formPage, confirmDeletePage, peoplePage, inviteCreatedPage, confirmRemovePage,
  settingsPage, confirmDeleteAccountPage,
};

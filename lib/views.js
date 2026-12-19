'use strict';
let assetVersion = '0';
function setAssetVersion(x) { assetVersion = x; }
const { html, raw } = require('./html');
const { TRIP_TYPES, OPERATOR_LABELS } = require('./validate');

const TABS = [
  ['home', 'Home', '/'],
  ['circle', 'My circle', '/circle'],
  ['list', 'My list', '/list'],
  ['add', 'Add', '/add'],
];

const stars = (n) => (n ? html`<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>` : '');
const cost = (n) => (n ? html`<span class="cost" aria-label="cost level ${n} of 5">${'$'.repeat(n)}</span>` : '');
const money = (n) => `$${Number(n).toLocaleString('en-US')}`;
const place = (d) => [d.city, d.country].filter(Boolean).join(', ');
const statusLabel = (s) => (s === 'been' ? 'Been there' : s === 'going' ? 'Going' : 'Want to go');
const initial = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthYear = (d) => { const m = /^(\d{4})-(\d{2})/.exec(String(d)); return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ''; };
const selMonth = (v) => (v.visited_month !== undefined ? v.visited_month : (/^\d{4}-(\d{2})/.exec(String(v.visited_on || '')) || [])[1]);
const selYear = (v) => (v.visited_year !== undefined ? v.visited_year : (/^(\d{4})-/.exec(String(v.visited_on || '')) || [])[1]);
const yearOptions = () => { const out = []; for (let y = new Date().getUTCFullYear() + 5; y >= 1950; y--) out.push(y); return out; };

function layout({ title, user, active, body, csrf }) {
  const nav = user ? html`<nav class="tabs" aria-label="Main">${TABS.map(([key, label, href]) =>
    html`<a href="${href}" class="${key === active ? 'on' : ''}"${key === active ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav>` : '';
  const top = user ? html`<header class="top"><a class="brand" href="/">My Bucket List</a>
    <a class="profile-link" href="/settings"><span class="avatar" aria-hidden="true">${initial(user.name)}</span><span>Profile</span></a></header>`
    : html`<header class="top"><span class="brand">My Bucket List</span></header>`;
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title} · My Bucket List</title>
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#1F7A6D">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="My Bucket List">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="icon" href="/icon-192.png">
<link rel="stylesheet" href="/style.css?v=${assetVersion}"></head>
<body class="${user ? 'in' : 'out'}">${top}<main>${body}</main>${nav}<script src="/app.js?v=${assetVersion}" defer></script></body></html>`;
}

const csrfField = (csrf) => html`<input type="hidden" name="_csrf" value="${csrf}">`;
const fieldErr = (errors, k) => (errors && errors[k] ? html`<p class="err" role="alert">${errors[k]}</p>` : '');

function messagePage({ title, heading, text, user, active, link }) {
  return layout({ title, user, active, body: html`<h1>${heading}</h1><p>${text}</p>${link ? html`<p><a class="btn" href="${link[0]}">${link[1]}</a></p>` : ''}` });
}

function signedOutPage() {
  return layout({ title: 'Invite only', body: html`
<h1>This is a private app</h1>
<p>My Bucket List is invite-only. To join, ask the friend who invited you to send you a new invite link, then tap it.</p>
<p class="muted">Already a member? On a device where you're signed in, open Profile and settings and tap Add another device. If you aren't signed in anywhere, ask the person who invited you for a sign-in link. A new invite would start a new, empty list.</p>
<p class="muted"><a href="/recover">Are you the owner? Sign back in with the setup code.</a></p>` });
}

function invalidInvitePage() {
  return layout({ title: 'Link expired', body: html`
<h1>This link has expired</h1>
<div class="card"><p>Invite links work once and expire after 7 days. This one has either been used or has run out.</p>
<p>Ask the friend who invited you to send you a new link. Nothing else is needed from you.</p></div>` });
}

function joinPage({ inviterName, token, csrf, error, name, group }) {
  return layout({ title: 'You\'re invited', body: html`
<h1>${inviterName} invited you</h1>
<p>My Bucket List is a small private place where friends keep a travel bucket list: places they want to go and places they have been.</p>
<form method="post" action="/join/${token}" class="card">
  <label for="name">Your first name</label>
  <input id="name" name="name" maxlength="40" required autocomplete="given-name" value="${name || ''}">
  ${group ? html`<fieldset class="radios"><legend>${inviterName} also put you in a group: ${group.name}</legend>
    <p class="muted full">${group.members.length ? html`Already in it: ${group.members.join(', ')}. People in a group can see each other's lists.` : 'You would be the first member besides the person who made it.'}</p>
    ${radio('group', 'join', 'Join the group', true)}
    ${radio('group', 'skip', 'Not now', false)}
  </fieldset>` : ''}
  ${error ? html`<p class="err" role="alert">${error}</p>` : ''}
  <button class="btn" type="submit">Join ${inviterName}'s circle</button>
</form>
<p class="muted">You stay signed in on this phone for 90 days. There is no password to remember.</p>
<p class="muted">Already a member on another device? Don't use this link, because it starts a new, empty list. Instead, on the device where you're signed in, open Profile and settings and tap Add another device.</p>` });
}

function signinPage({ token, name, current }) {
  return layout({ title: 'Sign in on this device', body: html`
<h1>Sign in as ${name}</h1>
<div class="card"><p>This puts ${name}'s My Bucket List on this device. The link works once.</p>
${current && current !== name ? html`<p class="err">This device is signed in as ${current} right now. Continuing signs ${current} out here.</p>` : ''}
<form method="post" action="/signin/${token}"><button class="btn" type="submit">Sign in on this device</button></form></div>
<p class="muted">You stay signed in on this device for 90 days. Then you can put the app on your Home Screen (steps are in Profile and settings).</p>` });
}

function invalidSigninPage() {
  return layout({ title: 'Link expired', body: html`
<h1>This sign-in link has expired</h1>
<div class="card"><p>Sign-in links work once and run out quickly. This one has either been used or has run out.</p>
<p>On a device where you're already signed in, open Profile and settings and tap Add another device to make a new one. If you aren't signed in anywhere, ask the friend who invited you for a sign-in link.</p></div>` });
}

function signinLinkPage({ user, url, forName }) {
  return layout({ title: 'Sign-in link', user, active: forName ? 'circle' : '', body: html`
<h1>${forName ? `Sign-in link for ${forName}` : 'Add another device'}</h1>
<div class="card">
  ${forName
    ? html`<p>Text this to ${forName}. It signs ${forName} back in to their own list on a new or replacement device. It works once and expires in 24 hours. Send it only to ${forName}: anyone with it can sign in as them.</p>`
    : html`<p>Open this link on your other device (for example, text or email it to yourself). It signs that device in to your list. It works once and expires in 15 minutes. Don't send it to anyone else: it signs in as you.</p>`}
  <label for="link">Link</label>
  <input id="link" readonly value="${url}">
  <p><button class="btn" type="button" data-copy="#link">Copy link</button>
  <button class="btn secondary" type="button" data-share="#link" data-share-title="My Bucket List sign-in" data-share-text="${forName ? 'Your sign-in link for My Bucket List:' : 'My Bucket List sign-in link:'}" hidden>Share…</button>
  <span class="muted" id="copied" role="status"></span></p>
</div>
<p><a href="${forName ? '/people' : '/settings'}">← Back</a></p>` });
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

function homePage({ user, emailOn, emailNotice, partnerAsks, showHomeTip, inviterName, count, csrf, suggestions, hero }) {
  return layout({ title: 'Home', user, active: 'home', body: html`
<h1>${inviterName ? html`${inviterName} invited you.` : html`Welcome, ${user.name}.`}</h1>
<p class="lead">Start your own bucket list, and see your friends’ lists.</p>
${showHomeTip ? html`<div class="card welcome-tip" id="home-tip">
  <h2>Put My Bucket List on your Home Screen</h2>
  <p>Then it opens with one tap, like any other app, and you stay signed in.</p>
  <ol><li>In Safari, tap Share (the square with an arrow pointing up). On an iPad it is at the top right. If you don't see it, tap ⋯ first.</li>
    <li>Scroll down and tap Add to Home Screen, then Add.</li>
    <li>From now on, open the app from its new icon.</li></ol>
  <p class="muted">Android: tap the ⋮ menu in Chrome, then Add to Home screen.</p>
  <form method="post" action="/home-tip/done" id="home-tip-form">${csrfField(csrf)}<button class="btn secondary small" type="submit">Got it</button></form>
</div>` : ''}
${hero ? html`<a class="hero" href="/d/${hero.dest_id}"><img src="/photo/${hero.photo_id}" alt="Photo of ${hero.name}"><span class="cap">${hero.name} · ${hero.mine ? 'your list' : hero.owner_name + '’s list'}</span></a>` : ''}
${partnerAsksCard(partnerAsks, csrf, 'home')}
${suggestionShelf(suggestions, csrf, 'home')}
<div class="card">
  <p>Keep one list of places you want to go and places you have been. Add a rating and what the trip cost if you like. Only the people in your circle can ever see it.</p>
  <p><a class="btn" href="/add">Add a destination to your list</a></p>
  ${count ? html`<p><a class="btn secondary" href="/list">See my list (${count})</a></p>` : ''}
</div>
<div class="card">
  <h2>Invite a friend</h2>
  <p>Send a private link by text. It works once and expires after 7 days.</p>
  <p><a class="btn secondary" href="/people">Invite a friend</a></p>
</div>
<div class="card"><h2>My circle</h2><p>See the lists of the people in your circle, comment, and add their ideas to your own list.</p>
  <p><a class="btn secondary" href="/circle">Open My circle</a></p></div>
<div class="card"><h2>Get ideas with Claude</h2><p>Not sure where to go next? Claude suggests five places based on your list.</p>
  <p><a class="btn secondary" href="/ideas">Get ideas</a></p></div>
${emailOn && !user.weekly_email ? html`<div class="card"><h2>Weekly email</h2><p>Get a short note each Sunday with what's new in your circle. Nothing is sent in a quiet week.</p>
  <form method="post" action="/settings/email" class="form">${csrfField(csrf)}<input type="hidden" name="weekly" value="on"><input type="hidden" name="back" value="home">
    <label for="home-email">Your email</label>
    <input id="home-email" name="email" type="email" maxlength="200" autocomplete="email" required value="${user.email || ''}" placeholder="name@example.com">
    <p><button class="btn" type="submit">Sign me up</button></p>
    <p class="muted">Only used for this note. Friends can't see it. You can turn it off anytime.</p></form></div>` : ''}
${emailNotice ? html`<p class="notice" role="status">${emailNotice}</p>` : ''}
<p class="muted">Tip: on an iPhone or iPad, tap Share, then Add to Home Screen, to put this app on your home screen. Steps are in <a href="/settings">Profile and settings</a>.</p>` });
}

function listPage({ user, items, filter, partnerName, listName }) {
  const tab = (key, label) => html`<a href="/list${key === 'all' ? '' : '?status=' + key}" class="chip ${filter === key ? 'on' : ''}">${label}</a>`;
  return layout({ title: 'My list', user, active: 'list', body: html`
<h1>${partnerName && listName ? listName + '’s list' : 'My list'}</h1>
${partnerName ? html`<p class="muted">Shared with ${partnerName}. Either of you can add or change anything here.</p>` : ''}
<div class="chips" role="group" aria-label="Filter">${tab('all', 'All')}${tab('want', 'Want to go')}${tab('going', 'Going')}${tab('been', 'Been there')}</div>
${items.length ? items.map((d) => html`
<a class="card dest${d.status === 'been' && d.cover ? ' has-thumb' : ''}" href="/d/${d.id}">
  ${d.status === 'been' && d.cover ? html`<img class="thumb" src="/photo/${d.cover}" alt="" loading="lazy">` : ''}
  <span class="dest-text">
  <span class="dest-name">${d.name}</span>
  <span class="tag ${d.status}">${statusLabel(d.status)}</span>
  <span class="muted line">${place(d)}${d.trip_type ? html`${place(d) ? ' · ' : ''}${d.trip_type}${d.operator ? ' · ' + d.operator : ''}` : ''}</span>
  ${d.status === 'been' ? html`<span class="line">${stars(d.stars)} ${cost(d.cost_level)}</span>` : ''}
  ${d.status === 'going' && d.visited_on ? html`<span class="muted line">${monthYear(d.visited_on)}</span>` : ''}
  </span>
</a>`) : html`<div class="card"><p>${filter === 'all' ? 'Your list is empty. Add the first destination you dream about, or one you have already visited.' : 'Nothing here yet.'}</p></div>`}
<p><a class="btn" href="/add">Add a destination</a> <a class="btn secondary" href="/ideas">Get ideas</a></p>` });
}

const when = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });

function destinationPage({ user, d, owner, isOwner, comments, visits, myVisit, onMine, csrf, photos, photosOn, photoLimit, guideId, guideOn }) {
  const ownerName = isOwner ? 'You' : owner.name;
  return layout({ title: d.name, user, active: isOwner ? 'list' : 'circle', body: html`
<p><a href="${isOwner ? '/list' : '/circle?who=u:' + owner.id}">← ${isOwner ? 'My list' : owner.name + '’s list'}</a></p>
<h1>${d.name}</h1>
<p><span class="tag ${d.status}">${statusLabel(d.status)}</span> <span class="muted">${place(d)}${isOwner ? '' : html` · on ${owner.name}’s list`}</span></p>
<div class="card">
  ${d.trip_type ? html`<p><strong>Trip type:</strong> ${d.trip_type}</p>` : ''}
  ${d.operator ? html`<p><strong>${OPERATOR_LABELS[d.trip_type] || 'Company'}:</strong> ${d.operator}</p>` : ''}
  ${d.status === 'been' ? html`
    <p><strong>${isOwner ? 'Did you like it?' : html`${owner.name}’s rating:`}</strong> ${stars(d.stars)}</p>
    ${d.days ? html`<p><strong>Trip length:</strong> ${d.days} ${d.days === 1 ? 'day' : 'days'}</p>` : ''}
    ${d.budget_amount !== null || d.cost_level ? html`<p><strong>Cost per person:</strong> ${d.budget_amount !== null ? money(d.budget_amount) : ''} ${cost(d.cost_level)}</p>` : ''}` : ''}
  ${d.visited_on && d.status !== 'want' ? html`<p><strong>When:</strong> ${monthYear(d.visited_on)}</p>` : ''}
  <h3>Highlights &amp; Attractions</h3>
  ${d.notes ? html`<p class="notes">${d.notes}</p>` : html`<p class="muted">None added yet.</p>`}
  ${tellMeMore({ csrf, name: d.name, city: d.city, country: d.country, trip_type: d.trip_type, guideId, guideOn, d: d.id, back: '/d/' + d.id })}
</div>
${isOwner ? html`<p><a class="btn" href="/d/${d.id}/edit">Edit destination</a> <a class="btn secondary" href="/d/${d.id}/suggest">Suggest to a friend</a> <a class="btn danger" href="/d/${d.id}/delete">Delete destination</a></p>` : html`
<div class="card">
  <p><a class="btn secondary" href="/d/${d.id}/suggest">Suggest to a friend</a></p>
  ${onMine ? html`<p><strong>On your list</strong> <a href="/d/${onMine}">See it</a></p>`
    : html`<form method="post" action="/d/${d.id}/add-to-mine">${csrfField(csrf)}<button class="btn" type="submit">Add to my list</button> <span class="muted">Saved as Want to go.</span></form>`}
</div>`}

<h2 id="photos">Photos</h2>
<div class="card">
  ${photos.length ? html`<div class="gallery">${photos.map((ph) => html`<div class="shot"><a href="/photo/${ph.id}/view"><img src="/photo/${ph.id}" alt="Photo of ${d.name}" loading="lazy"></a>
    ${isOwner ? html`<form method="post" action="/d/${d.id}/photos/${ph.id}/delete">${csrfField(csrf)}<button class="btn small secondary" type="submit">Delete</button></form>` : ''}</div>`)}</div>`
    : html`<p class="muted">${isOwner ? 'No photos yet.' : 'No photos.'}</p>`}
  ${isOwner ? (photosOn ? (photos.length >= photoLimit ? html`<p class="muted">This destination holds ${photoLimit} photos. Delete one to add another.</p>` : html`
  <p><label class="btn" for="photo-input">Add photos</label>
  <input id="photo-input" class="visually-hidden" type="file" accept="image/*" multiple data-upload="/d/${d.id}/photos" data-csrf="${csrf}"></p>
  <p class="muted" id="upload-status" role="status">Photos are shrunk on your phone first and shared only with people in your circle.</p>`)
    : html`<p class="muted">Photos turn on after the hosting upgrade.</p>`) : ''}
</div>

<h2>Friends who’ve been</h2>
<div class="card">
  ${d.status === 'been' ? html`<div class="row"><span><strong>${ownerName}</strong> ${stars(d.stars)} ${cost(d.cost_level)}</span></div>` : ''}
  ${visits.map((v) => html`<div class="row visit"><span><strong>${v.user_id === user.id ? 'You' : v.name}</strong> ${stars(v.stars)} ${cost(v.cost_level)}${v.budget_amount !== null ? html` ${money(v.budget_amount)} per person` : ''}${v.comment ? html`<br><span class="muted">${v.comment}</span>` : ''}</span></div>`)}
  ${d.status !== 'been' && !visits.length ? html`<p class="muted">Nobody in your circle has been here yet.</p>` : ''}
</div>
${isOwner ? '' : html`
<details class="card been-toggle">
  <summary class="btn secondary">${myVisit ? 'Edit your visit' : 'I’ve been here'}</summary>
  <p class="muted">Been to ${d.name}? Add your rating so ${ownerName} can see it.</p>
  <form method="post" action="/d/${d.id}/been" class="form">${csrfField(csrf)}
    <fieldset class="radios five"><legend>Did you like it?</legend>
      ${[1, 2, 3, 4, 5].map((n) => radio('stars', n, `${n} ★`, myVisit && Number(myVisit.stars) === n, 'required'))}</fieldset>
    <div class="two">
      <div><label for="v_cost">Cost level</label><select id="v_cost" name="cost_level"><option value="">Not chosen</option>
        ${[1, 2, 3, 4, 5].map((n) => html`<option value="${n}"${myVisit && Number(myVisit.cost_level) === n ? raw(' selected') : ''}>${'$'.repeat(n)}</option>`)}</select></div>
      <div><label for="v_budget">Cost per person ($)</label><input id="v_budget" name="budget_amount" inputmode="numeric" value="${myVisit && myVisit.budget_amount !== null ? myVisit.budget_amount : ''}" placeholder="Optional"></div>
    </div>
    <label for="v_comment">Your review (optional)</label>
    <textarea id="v_comment" name="comment" rows="2" maxlength="500">${myVisit ? myVisit.comment : ''}</textarea>
    <p><button class="btn" type="submit">Save my visit</button></p>
  </form>
  ${myVisit ? html`<form method="post" action="/d/${d.id}/unbeen">${csrfField(csrf)}<button class="btn small secondary" type="submit">Remove my visit</button></form>` : ''}
</details>`}

<h2 id="comments">Comments</h2>
<div class="card">
  ${comments.length ? comments.map((c) => html`<div class="comment">
    <p><strong>${c.author_id === user.id ? 'You' : c.author_name}</strong> <span class="muted">${when(c.created_at)}</span></p>
    <p class="notes">${c.body}</p>
    ${isOwner || c.author_id === user.id ? html`<form method="post" action="/d/${d.id}/comment/${c.id}/delete">${csrfField(csrf)}<button class="btn small secondary" type="submit">Delete comment</button></form>` : ''}
  </div>`) : html`<p class="muted">No comments yet.</p>`}
  <form method="post" action="/d/${d.id}/comment" class="form">${csrfField(csrf)}
    <label for="body">Add a comment</label>
    <textarea id="body" name="body" rows="3" maxlength="1000" required></textarea>
    <p><button class="btn" type="submit">Post comment</button></p>
  </form>
  <p class="muted">Only people who can see you will see your comment.</p>
</div>` });
}

function radio(name, value, label, checked, extra) {
  return html`<label class="radio"><input type="radio" name="${name}" value="${value}"${checked ? raw(' checked') : ''}${extra ? raw(' ' + extra) : ''}> ${label}</label>`;
}

function formPage({ user, v, errors, csrf, action, title, submitLabel, cancel }) {
  v = v || { status: 'want' };
  const been = v.status === 'been';
  const going = v.status === 'going';
  const want = !been && !going;
  return layout({ title, user, active: action === '/add' ? 'add' : 'list', body: html`
<h1>${title}</h1>
${errors && Object.keys(errors).length ? html`<p class="err" role="alert">Please fix the items marked below.</p>` : ''}
<form method="post" action="${action}" class="card form" novalidate>
  ${csrfField(csrf)}
  <label for="name">Where?</label>
  <input id="name" name="name" maxlength="100" required value="${v.name || ''}" placeholder="For example: Italy, or the Amalfi Coast">
  ${fieldErr(errors, 'name')}
  <details id="more-details" class="more"${!want || v.city || v.country || (errors && (errors.city || errors.country)) ? raw(' open') : ''}>
    <summary>More details: city and country (optional)</summary>
    <div class="two">
      <div><label for="city">City</label><input id="city" name="city" maxlength="80" value="${v.city || ''}"></div>
      <div><label for="country">Country</label><input id="country" name="country" maxlength="80" value="${v.country || ''}"></div>
    </div>
    ${fieldErr(errors, 'city')}${fieldErr(errors, 'country')}
  </details>
  <fieldset class="radios"><legend>Status</legend>
    ${radio('status', 'want', 'Want to go', !been && !going, 'class="js-status"')}
    ${radio('status', 'going', 'Going', going, 'class="js-status"')}
    ${radio('status', 'been', 'Been there', been, 'class="js-status"')}
  </fieldset>
  ${fieldErr(errors, 'status')}
  <label for="trip_type">Type of trip</label>
  <select id="trip_type" name="trip_type"><option value="">Not chosen</option>
    ${TRIP_TYPES.map((t) => html`<option value="${t}"${v.trip_type === t ? raw(' selected') : ''}>${t}</option>`)}</select>
  ${fieldErr(errors, 'trip_type')}
  <div id="operator-field" data-labels="${JSON.stringify(OPERATOR_LABELS)}"${OPERATOR_LABELS[v.trip_type] ? '' : raw(' hidden')}>
    <label for="operator" id="operator-label">${OPERATOR_LABELS[v.trip_type] || 'Company or resort'} ${want ? '(optional)' : '(required)'}</label>
    <input id="operator" name="operator" maxlength="100" value="${v.operator || ''}" placeholder="For example: Viking, Globus, Sandals">
    ${fieldErr(errors, 'operator')}
  </div>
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
  </div>
  <div id="when-field"${been || going ? '' : raw(' hidden')}>
    <fieldset class="when"><legend id="when-legend">${going ? 'When are you going?' : 'When did you go?'} (optional)</legend>
      <p class="muted full">Month and year are enough.</p>
      <div class="two">
        <div><label for="visited_month">Month</label>
          <select id="visited_month" name="visited_month"><option value="">Not chosen</option>
            ${MONTHS.map((m, i) => html`<option value="${i + 1}"${Number(selMonth(v)) === i + 1 ? raw(' selected') : ''}>${m}</option>`)}</select></div>
        <div><label for="visited_year">Year</label>
          <select id="visited_year" name="visited_year"><option value="">Not chosen</option>
            ${yearOptions().map((y) => html`<option value="${y}"${Number(selYear(v)) === y ? raw(' selected') : ''}>${y}</option>`)}</select></div>
      </div>
    </fieldset>
    ${fieldErr(errors, 'visited_on')}
  </div>
  <label for="notes">Highlights &amp; Attractions</label>
  <textarea id="notes" name="notes" rows="4" maxlength="2000" placeholder="Things you want to see or do there, or loved when you went">${v.notes || ''}</textarea>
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

function peoplePage({ user, inviter, invited, pending, used, cap, csrf, notice, error, myGroups, memberGroups, invitations }) {
  return layout({ title: 'Invite a friend', user, active: 'circle', body: html`
<p><a href="/circle">← My circle</a></p>
<h1>Invite a friend</h1>
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}${error ? html`<p class="err" role="alert">${error}</p>` : ''}
${invitations.length ? html`<div class="card"><h2>Group invitations</h2>${invitations.map((g) => html`
  <div class="invitation"><p><strong>${g.creator_name}</strong> would like to add you to <strong>${g.name}</strong>.</p>
  <p class="muted">${g.members.length ? html`Already in it: ${g.members.join(', ')}. People in a group can see each other's lists.` : 'Nobody else is in it yet.'}</p>
  <form method="post" action="/groups/${g.id}/accept" class="inline">${csrfField(csrf)}<button class="btn small" type="submit">Join the group</button></form>
  <form method="post" action="/groups/${g.id}/decline" class="inline">${csrfField(csrf)}<button class="btn small secondary" type="submit">No thanks</button></form></div>`)}</div>` : ''}
<div class="card">
  <h2>Make an invite link</h2>
  <p>Send it by text. Each link works once and expires after 7 days. You have used ${used} of ${cap} invites.</p>
  <form method="post" action="/people/invite" class="form">${csrfField(csrf)}
    <label for="for_name">Who is it for?</label>
    <input id="for_name" name="for_name" maxlength="40" placeholder="For example: Leigh" autocomplete="off">
    <p class="muted">Only you see this, so you know whose link is waiting. It also fills in their name when they join; they can change it.</p>
    ${myGroups.length ? html`<label for="group">Put them in a group?</label>
    <select id="group" name="group_id"><option value="">No group (they will see only you)</option>
      ${myGroups.map((g) => html`<option value="${g.id}">${g.name}</option>`)}</select>` : ''}
    <p><button class="btn" type="submit">Make an invite link</button></p></form>
</div>
<div class="card"><h2>Your groups</h2>
  <p class="muted">People in the same group can see each other. Only you can add or remove people from a group you made.</p>
  ${myGroups.map((g) => html`<div class="row"><span>${g.name} <span class="muted">${g.member_count} ${g.member_count === 1 ? 'person' : 'people'}</span></span><a class="btn small secondary" href="/groups/${g.id}">Open</a></div>`)}
  <form method="post" action="/groups" class="form">${csrfField(csrf)}
    <label for="gname">Create a group</label>
    <input id="gname" name="name" maxlength="40" placeholder="For example: College friends" required>
    <p><button class="btn secondary" type="submit">Create group</button></p></form>
</div>
${pending.length ? html`<div class="card"><h2>Waiting to be used</h2>${pending.map((p) => html`
  <form method="post" action="/people/invite/${p.id}/cancel" class="row">${csrfField(csrf)}
    <span>${p.for_name ? html`<strong>For ${p.for_name}</strong><br>` : html`<strong>No name</strong><br>`}<span class="muted">Made ${new Date(p.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}, expires ${new Date(p.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}${p.group_name ? html`, group ${p.group_name}` : ''}</span></span>
    <button class="btn small secondary" type="submit">Cancel link</button></form>`)}</div>` : ''}
<div class="card"><h2>People you invited</h2>
${invited.length ? html`<p class="muted">If someone loses their phone or gets a new one, make them a sign-in link. It gets them back in to their own list; a new invite would start an empty one.</p>
${invited.map((p) => html`<div class="row"><span>${p.name}</span><span><form method="post" action="/people/signin-link/${p.id}" class="inline">${csrfField(csrf)}<button class="btn small secondary" type="submit">Sign-in link</button></form> <a class="btn small danger" href="/people/remove/${p.id}">Remove</a></span></div>`)}`
    : html`<p class="muted">No one yet.</p>`}</div>
${memberGroups.length ? html`<div class="card"><h2>Groups you are in</h2>${memberGroups.map((g) => html`
  <div class="row"><span>${g.name} <span class="muted">made by ${g.creator_name}</span></span><a class="btn small secondary" href="/groups/${g.id}">Open</a></div>`)}</div>` : ''}
<div class="card"><h2>Who invited you</h2>${inviter ? html`<p>${inviter.name}</p>` : html`<p class="muted">You started this circle.</p>`}</div>` });
}

function inviteCreatedPage({ user, url, csrf, expires, forName }) {
  return layout({ title: 'Invite link', user, active: 'circle', body: html`
<h1>${forName ? 'Invite link for ' + forName : 'Your invite link'}</h1>
<div class="card">
  <p>Send this link to ${forName || 'one friend'}. It works once and expires on ${expires}. For safety it is shown only now.</p>
  <label for="link">Link</label>
  <input id="link" readonly value="${url}">
  <p><button class="btn" type="button" data-copy="#link">Copy link</button>
  <button class="btn secondary" type="button" data-share="#link" hidden>Share by text…</button>
  <span class="muted" id="copied" role="status"></span></p>
</div>
<p><a href="/people">← Back to Invite a friend</a></p>` });
}

function confirmRemovePage({ user, person, csrf }) {
  return layout({ title: 'Remove person', user, active: 'circle', body: html`
<h1>Remove ${person.name}?</h1>
<div class="card"><p>${person.name} will lose access to the app. The people ${person.name} invited keep their own lists. You can invite ${person.name} again later with a new link.</p>
<form method="post" action="/people/remove/${person.id}">${csrfField(csrf)}
<button class="btn danger" type="submit">Yes, remove ${person.name}</button> <a class="btn secondary" href="/people">Keep ${person.name}</a></form></div>` });
}

function settingsPage({ user, csrf, notice, error, partner, candidates, asked, asks, isOwner, emailOn }) {
  return layout({ title: 'Settings', user, active: '', body: html`
<h1>Profile and settings</h1>
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}${error ? html`<p class="err" role="alert">${error}</p>` : ''}
<form method="post" action="/settings" class="card">${csrfField(csrf)}
  <label for="name">Your name</label><input id="name" name="name" maxlength="40" required value="${user.name}">
  <p><button class="btn" type="submit">Save name</button></p></form>
${partnerCard({ csrf, partner, candidates: candidates || [], asked, asks: asks || [] })}
<div class="card" id="email"><h2>Weekly email</h2>
  <p>A short note once a week with what's new in your circle: new destinations, and friends' comments, ratings and photos on your list. Nothing is sent in a week with nothing new.</p>
  ${emailOn ? '' : html`<p class="muted">The weekly email isn't switched on for the app yet, but you can save your choice now.</p>`}
  <form method="post" action="/settings/email" class="form">${csrfField(csrf)}
    <label for="email">Your email</label>
    <input id="email" name="email" type="email" maxlength="200" autocomplete="email" value="${user.email || ''}" placeholder="name@example.com">
    <label class="check"><input type="checkbox" name="weekly" value="on"${user.weekly_email ? raw(' checked') : ''}> Send me the weekly email</label>
    <p class="muted">Your email is only used for this note. Friends can't see it.</p>
    <p><button class="btn secondary" type="submit">Save</button></p></form></div>
<div class="card"><h2>Add another device</h2>
  <p>Want My Bucket List on your iPad as well as your phone (or on a new phone)? Make a one-time link here and open it on the other device. It signs in to this same list.</p>
  <form method="post" action="/settings/device-link">${csrfField(csrf)}<button class="btn secondary" type="submit">Make a sign-in link</button></form></div>
<div class="card"><h2>Put the app on your Home Screen</h2>
  <p class="muted">Then it opens with one tap, like any other app.</p>
  <p><strong>iPhone or iPad (Safari):</strong></p>
  <ol><li>Open this app in Safari.</li>
    <li>Tap Share (the square with an arrow pointing up). On an iPad it is at the top right. If you don't see it, tap ⋯ first.</li>
    <li>Scroll down and tap Add to Home Screen, then Add.</li></ol>
  <p><strong>Android (Chrome):</strong> tap the ⋮ menu, then Add to Home screen.</p></div>
${isOwner ? html`<div class="card"><h2>Ideas usage</h2><p>See how many idea requests were used and what they cost.</p><p><a class="btn secondary" href="/ideas/usage">Open Ideas usage</a></p></div>` : ''}
<div class="card"><h2>Sign out</h2><p>You will need a new invite link from your inviter to sign back in on this phone.</p>
  <form method="post" action="/logout">${csrfField(csrf)}<button class="btn secondary" type="submit">Sign out</button></form></div>
<div class="card"><h2>Delete my account</h2><p>Removes your list and everything you added. The people you invited keep their own lists.</p>
  <p><a class="btn danger" href="/settings/delete">Delete my account…</a></p></div>` });
}

function partnerAsksCard(asks, csrf, back) {
  if (!asks || !asks.length) return '';
  return html`<div class="card welcome-tip"><h2>Travel partner request</h2>${asks.map((a) => html`
  <p><strong>${a.name}</strong> would like to be your travel partner and share one bucket list.</p>
  <ul><li>Your destinations and ${a.name}’s are merged into one list. If you both have the same one, it is kept once, with both of your photos and comments.</li>
    <li>Either of you can add, change or delete anything on it.</li>
    <li>Everyone in your circle and everyone in ${a.name}’s circle sees the shared list, as “${a.name} & you”.</li>
    <li>Either of you can stop sharing later. Then each of you gets back the destinations you added.</li></ul>
  <form method="post" action="/partner/accept/${a.id}" class="inline">${csrfField(csrf)}<button class="btn small" type="submit">Yes, share one list</button></form>
  <form method="post" action="/partner/decline/${a.id}" class="inline">${csrfField(csrf)}<input type="hidden" name="back" value="${back}"><button class="btn small secondary" type="submit">No thanks</button></form>`)}</div>`;
}

function partnerCard({ csrf, partner, candidates, asked, asks }) {
  if (partner) {
    return html`<div class="card"><h2>Travel partner</h2>
  <p>You and <strong>${partner.name}</strong> share one bucket list. Either of you can add, change or delete anything on it.</p>
  <p><a class="btn small secondary" href="/partner/unlink">Stop sharing…</a></p></div>`;
  }
  if (asks.length) return partnerAsksCard(asks, csrf, 'settings');
  return html`<div class="card"><h2>Travel partner</h2>
  <p>Travel with someone? Share one bucket list with them. You each keep your own sign-in, and your lists are merged into one.</p>
  ${asked ? html`<p>You asked <strong>${asked.name}</strong>. They will see it on their Home page.</p>
  <form method="post" action="/partner/cancel">${csrfField(csrf)}<button class="btn small secondary" type="submit">Cancel the request</button></form>`
    : candidates.length ? html`<form method="post" action="/partner/ask" class="form">${csrfField(csrf)}
    <label for="partner">Who?</label>
    <select id="partner" name="user_id">${candidates.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>
    <p><button class="btn secondary" type="submit">Ask to be travel partners</button></p></form>`
    : html`<p class="muted">Your travel partner needs to be in your circle first. Invite them, then come back here.</p>`}</div>`;
}

function confirmUnlinkPage({ user, partner, csrf }) {
  return layout({ title: 'Stop sharing', user, active: '', body: html`
<h1>Stop sharing with ${partner.name}?</h1>
<div class="card"><p>Each of you gets your own list again, with the destinations you added. Destinations you both had before you started sharing go on both lists. Photos and comments stay with the destination they were added to.</p>
<form method="post" action="/partner/unlink">${csrfField(csrf)}<button class="btn danger" type="submit">Yes, stop sharing</button> <a class="btn secondary" href="/settings">Keep sharing</a></form></div>` });
}

function confirmDeleteAccountPage({ user, csrf }) {
  return layout({ title: 'Delete account', user, active: '', body: html`
<h1>Delete your account?</h1>
<div class="card"><p>This permanently deletes your list, your destinations, and your invite links. The people you invited keep their own lists as their own circle. This cannot be undone.</p>
<form method="post" action="/settings/delete">${csrfField(csrf)}
<button class="btn danger" type="submit">Yes, delete my account</button> <a class="btn secondary" href="/settings">Cancel</a></form></div>` });
}

function suggestionShelf(suggestions, csrf, back) {
  if (!suggestions || !suggestions.length) return '';
  return html`<div class="card shelf"><h2>Suggested for you</h2>
  <p class="muted">Nothing is added to your list unless you say yes.</p>
  ${suggestions.map((g) => html`<div class="suggestion">
    <p><strong>${g.from_name}</strong> suggests <strong>${g.name}</strong><span class="muted"> ${place(g)}${g.trip_type ? html`${place(g) ? ' · ' : ''}${g.trip_type}${g.operator ? ' · ' + g.operator : ''}` : ''}</span></p>
    ${g.note ? html`<p class="notes">${g.note}</p>` : ''}
    <form method="post" action="/suggestions/${g.id}/accept" class="inline">${csrfField(csrf)}<button class="btn small" type="submit">Add to my list</button></form>
    <form method="post" action="/suggestions/${g.id}/dismiss" class="inline">${csrfField(csrf)}<input type="hidden" name="back" value="${back}"><button class="btn small secondary" type="submit">No thanks</button></form>
  </div>`)}</div>`;
}

function suggestPage({ user, d, people, csrf, error, sentTo }) {
  return layout({ title: 'Suggest to a friend', user, active: 'circle', body: html`
<p><a href="/d/${d.id}">← ${d.name}</a></p>
<h1>Suggest ${d.name}</h1>
${sentTo ? html`<p class="notice" role="status">Sent to ${sentTo}. It shows up in their “Suggested for you”, and they decide whether to add it.</p>` : ''}
${error ? html`<p class="err" role="alert">${error}</p>` : ''}
${people.length ? html`<form method="post" action="/d/${d.id}/suggest" class="card form">${csrfField(csrf)}
  <p class="muted">Only the name, place and trip type are shared. Your notes, ratings and photos stay where they are.</p>
  <label for="to">Who is it for?</label>
  <select id="to" name="to" required>${people.map((x) => html`<option value="${x.id}">${x.name}${x.has_it ? ' (already has it)' : ''}</option>`)}</select>
  <label for="note">Add a note (optional)</label>
  <textarea id="note" name="note" rows="3" maxlength="300" placeholder="You would love the food here."></textarea>
  <p><button class="btn" type="submit">Send suggestion</button></p></form>`
  : html`<div class="card"><p>There is nobody in your circle to suggest this to yet.</p></div>`}` });
}

function photoViewerPage({ user, ph, mine, index, total, prev, next }) {
  return layout({ title: ph.name, user, active: mine ? 'list' : 'circle', body: html`
<div class="viewer">
  <p class="viewer-bar"><a class="btn" href="/d/${ph.dest_id}#photos">✕ Close</a> <span class="muted">${ph.name} · ${index} of ${total}</span></p>
  <img src="/photo/${ph.id}" alt="Photo of ${ph.name}">
  ${total > 1 ? html`<p class="viewer-nav">
    ${prev ? html`<a class="btn secondary" href="/photo/${prev}/view">← Previous</a>` : html`<span></span>`}
    ${next ? html`<a class="btn secondary" href="/photo/${next}/view">Next →</a>` : html`<span></span>`}</p>` : ''}
</div>` });
}

function circlePage({ user, myListName, groups, who, status, people, myGroups, csrf, suggestions }) {
  const chip = (key, label) => html`<a href="/circle?who=${encodeURIComponent(who)}${key === 'all' ? '' : '&status=' + key}" class="chip ${status === key ? 'on' : ''}">${label}</a>`;
  return layout({ title: 'My circle', user, active: 'circle', body: html`
<h1>My circle</h1>
${suggestionShelf(suggestions, csrf, 'circle')}
<p class="muted">People in your groups, people you invited, and the person who invited you. Your friends’ other friends are never shown.</p>
<p><a class="btn secondary" href="/people">Invite a friend</a></p>
<form method="get" action="/circle" class="card form">
  <label for="who">Whose list</label>
  <select id="who" name="who" data-auto>
    <option value="all"${who === 'all' ? raw(' selected') : ''}>Everyone in my circle</option>
    ${myGroups.map((g) => html`<option value="g:${g.id}"${who === 'g:' + g.id ? raw(' selected') : ''}>Group: ${g.name}</option>`)}
    <option value="u:${user.list_id}"${who === 'u:' + user.list_id ? raw(' selected') : ''}>${myListName && myListName !== user.name ? myListName + ' (us)' : user.name + ' (me)'}</option>
    ${people.map((p) => html`<option value="u:${p.id}"${who === 'u:' + p.id ? raw(' selected') : ''}>${p.name}</option>`)}
  </select>
  <input type="hidden" name="status" value="${status}">
  <noscript><button class="btn small" type="submit">Show</button></noscript>
</form>
<div class="chips" role="group" aria-label="Filter">${chip('all', 'All')}${chip('want', 'Want to go')}${chip('going', 'Going')}${chip('been', 'Been there')}</div>
${groups.length ? groups.map((g) => html`
<div class="card place">
  <span class="dest-name">${g.title}</span>
  <span class="muted line">${g.where}</span>
  ${g.entries.map((e) => html`<div class="entry"><span><strong>${e.mine ? 'You' : e.owner_name}</strong>
    ${e.status === 'been' ? html`${e.mine ? 'have been' : 'has been'} there ${stars(e.stars)} ${cost(e.cost_level)}` : (e.status === 'going' ? (e.mine ? 'are going' : 'is going') : (e.mine ? 'want to go' : 'wants to go'))}</span>
    <span class="entry-links"><a class="btn small secondary" href="/d/${e.id}">Open</a>${e.mine || who === 'u:' + e.owner_id ? '' : html`<a class="btn small secondary" href="/circle?who=u:${e.owner_id}">See ${e.owner_name}’s list</a>`}</span></div>`)}
  <span class="line muted">${g.comment_count} ${g.comment_count === 1 ? 'comment' : 'comments'}</span>
  ${g.mineId ? html`<span class="tag want">On your list</span>`
    : html`<form method="post" action="/d/${g.entries[0].id}/add-to-mine">${csrfField(csrf)}<button class="btn small" type="submit">Add to my list</button></form>`}
</div>`) : html`<div class="card"><p>Nothing here yet. When people in your circle add destinations, they will appear here. You can invite a friend to get started.</p></div>`}` });
}

function groupPage({ user, group, members, isCreator, candidates, csrf, notice, error }) {
  return layout({ title: group.name, user, active: 'circle', body: html`
<p><a href="/people">← Invite a friend</a></p>
<h1>${group.name}</h1>
<p class="muted">Made by ${group.creator_name}. People in this group can see each other’s lists.</p>
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}${error ? html`<p class="err" role="alert">${error}</p>` : ''}
<div class="card"><h2>Members</h2>
  ${members.map((m) => html`<div class="row"><span>${m.name}${m.id === group.creator_id ? html` <span class="muted">(made it)</span>` : ''}${m.status === 'pending' ? html` <span class="muted">(waiting to accept)</span>` : ''}</span>
    ${isCreator && m.id !== group.creator_id ? html`<form method="post" action="/groups/${group.id}/remove/${m.id}">${csrfField(csrf)}<button class="btn small danger" type="submit">Remove</button></form>` : ''}</div>`)}
</div>
${isCreator ? html`
<div class="card"><h2>Add someone</h2>
  ${candidates.length ? html`<p class="muted">They will see who is in the group first, and can say no.</p>
  <form method="post" action="/groups/${group.id}/add" class="form">${csrfField(csrf)}
    <label for="person">Person from your circle</label>
    <select id="person" name="user_id">${candidates.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select>
    <p><button class="btn" type="submit">Ask them to join</button></p></form>`
    : html`<p class="muted">Everyone in your circle is already in this group or has been asked. To add someone new, make an invite link and pick this group.</p>`}
</div>
<p><a class="btn danger" href="/groups/${group.id}/delete">Delete this group…</a></p>`
  : html`<form method="post" action="/groups/${group.id}/leave">${csrfField(csrf)}<button class="btn danger" type="submit">Leave this group</button></form>`}` });
}

function confirmDeleteGroupPage({ user, group, csrf }) {
  return layout({ title: 'Delete group', user, active: 'circle', body: html`
<h1>Delete ${group.name}?</h1>
<div class="card"><p>The group goes away. People in it who are not otherwise in each other's circles will no longer see each other's lists. Nobody’s lists or comments are deleted.</p>
<form method="post" action="/groups/${group.id}/delete">${csrfField(csrf)}
<button class="btn danger" type="submit">Yes, delete the group</button> <a class="btn secondary" href="/groups/${group.id}">Keep it</a></form></div>` });
}

function recoverPage({ enabled, error }) {
  return layout({ title: 'Owner sign-in', body: html`
<h1>Owner sign-in</h1>
${enabled ? html`<p>If you are the owner and lost your sign-in, enter the setup code. It signs you back in to the first account. Treat the setup code like a password.</p>
<form method="post" action="/recover" class="card">
  <label for="code">Setup code</label>
  <input id="code" name="code" type="password" required autocomplete="off">
  ${error ? html`<p class="err" role="alert">${error}</p>` : ''}
  <button class="btn" type="submit">Sign in as the owner</button>
</form>` : html`<p>Owner sign-in is not turned on. Set the <strong>SETUP_CODE</strong> setting in Render first.</p>`}` });
}

const usd = (n) => (n < 0.01 && n > 0 ? '<1¢' : n < 1 ? Math.round(n * 100) + '¢' : '$' + n.toFixed(2));

// What a set of ideas is called in lists: what was asked for, plus the places Claude suggested.
function ideaSetLabel(r) {
  return r.prompt || 'Claude’s suggestions';
}

function ideasPage({ user, csrf, enabled, limits, recent, saved, prompt, error, notice }) {
  return layout({ title: 'Get ideas', user, active: 'list', body: html`
<p><a href="/list">← My list</a></p>
<h1>Get ideas with Claude</h1>
${error ? html`<p class="err" role="alert">${error}</p>` : ''}
${enabled ? html`<form method="post" action="/ideas" class="card form" data-busy="Asking Claude…">${csrfField(csrf)}
  <p>Claude suggests five places you might love, with a trip length and a rough cost (not including airfare). Nothing is added to your list unless you tap “Add to my list”.</p>
  <label for="prompt">What are you in the mood for? (optional)</label>
  <input id="prompt" name="prompt" maxlength="200" value="${prompt || ''}" placeholder="For example: a relaxing week in the sun, or a food trip in Europe">
  <p class="muted">You have <strong>${limits.left} of ${limits.perPerson}</strong> idea requests left today. They reset at midnight.</p>
  ${limits.left > 0 ? html`<p><button class="btn" type="submit">Get ideas</button></p>` : html`<p class="muted">Come back tomorrow for more.</p>`}
  <p class="muted">Claude sees the places on your list, with your star ratings, trip lengths, costs and trip types, and what you type here. It does not see your Highlights &amp; Attractions, your photos, or your friends’ lists.</p>
</form>` : html`<div class="card"><p>Get ideas is not turned on yet. The owner needs to add the Claude key in Render.</p></div>`}
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}
${saved && saved.length ? html`<div class="card"><h2>Saved ideas</h2>
  ${saved.map((r) => html`<div class="row"><span><a href="/ideas/${r.id}">${ideaSetLabel(r)}</a> <span class="muted">· ${r.user_id === user.id ? 'you' : r.asked_by} · ${new Date(r.saved_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}</span></span>
    <form method="post" action="/ideas/${r.id}/unsave" class="inline">${csrfField(csrf)}<button class="btn small secondary" type="submit">Remove</button></form></div>`)}</div>` : ''}
${recent.length ? html`<div class="card"><h2>Recent ideas (not saved)</h2><p class="muted">Your last 5. Open one and tap Save these ideas to keep it.</p>
  ${recent.map((r) => html`<p><a href="/ideas/${r.id}">${ideaSetLabel(r)}</a> <span class="muted">· ${new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}</span></p>`)}</div>` : ''}` });
}

function ideasResultPage({ user, csrf, rq, items, limits, enabled, notice }) {
  return layout({ title: 'Ideas', user, active: 'list', body: html`
<p><a href="/ideas">← Get ideas</a></p>
<h1>Ideas for you</h1>
<p class="muted">${rq.user_id === user.id ? '' : rq.asked_by + ' asked Claude. '}${rq.prompt ? 'Asked for: ' + rq.prompt : 'A mix to surprise you.'}</p>
${rq.saved_at ? html`<form method="post" action="/ideas/${rq.id}/unsave">${csrfField(csrf)}<input type="hidden" name="back" value="set"><span class="chip on">✓ Saved</span> <button class="btn small secondary" type="submit">Remove from saved</button></form>`
  : html`<form method="post" action="/ideas/${rq.id}/save">${csrfField(csrf)}<button class="btn" type="submit">Save these ideas</button> <span class="muted">Nothing is added to your list.</span></form>`}
${notice ? html`<p class="notice" role="status">${notice} <a href="/list">See my list</a></p>` : ''}
${items.map((g, i) => html`<div class="card idea">
  <h2>${g.name}</h2>
  <p class="muted">${place(g)}${g.trip_type ? (place(g) ? ' · ' : '') + g.trip_type : ''}</p>
  <p>${g.why}</p>
  <p>${g.days ? html`<strong>${g.days} days</strong>` : ''}${g.days && g.rough_cost ? ' · ' : ''}${g.rough_cost ? html`about <strong>${g.rough_cost}</strong> per person, plus airfare` : ''}</p>
  <div class="entry-links">${g.added ? html`<span class="muted">✓ On your list</span>` : html`<form method="post" action="/ideas/${rq.id}/add" class="inline">${csrfField(csrf)}<input type="hidden" name="i" value="${i}"><button class="btn small" type="submit">Add to my list</button></form>`}
  ${tellMeMore({ csrf, name: g.name, city: g.city, country: g.country, trip_type: g.trip_type, guideId: g.guideId, guideOn: enabled, back: '/ideas/' + rq.id, small: true })}</div>
</div>`)}
<p class="muted">Costs and trip lengths are Claude’s rough estimates. Costs don’t include airfare. Check prices before you plan.</p>
${enabled && limits.left > 0 ? html`<form method="post" action="/ideas" data-busy="Asking Claude…">${csrfField(csrf)}
  <input type="hidden" name="prompt" value="${rq.prompt}"><input type="hidden" name="more_from" value="${rq.id}">
  <button class="btn secondary" type="submit">Show me different ideas</button> <span class="muted">${limits.left} of ${limits.perPerson} left today</span></form>`
  : html`<p class="muted">You have used your ${limits.perPerson} idea requests for today.</p>`}` });
}

function ideasUsagePage({ user, sum, people, today, cap, perPerson, model, enabled }) {
  return layout({ title: 'Ideas usage', user, active: '', body: html`
<p><a href="/settings">← Settings</a></p>
<h1>Ideas usage</h1>
<div class="card">
  <p>Claude key: <strong>${enabled ? 'on' : 'not set'}</strong> · Model: ${model}</p>
  <p>Today: <strong>${today} of ${cap}</strong> requests for the whole group. Each person gets ${perPerson} a day.</p>
  <p>This month: <strong>${sum.ok}</strong> requests, about <strong>${usd(sum.cost)}</strong> (${sum.tokens.toLocaleString('en-US')} tokens)${sum.failed ? html`, ${sum.failed} failed (not counted)` : ''}.</p>
  <p class="muted">Costs are estimates from the token counts. Your Anthropic Console shows the exact bill.</p>
</div>
${people.length ? html`<div class="card"><h2>By person this month</h2>${people.map((x) => html`<p>${x.name}: ${x.n} requests, about ${usd(x.cost)}</p>`)}</div>` : ''}` });
}

// "Tell me more": opens the saved guide if there is one, otherwise asks Claude for it.
function tellMeMore({ csrf, name, city, country, trip_type, guideId, guideOn, d, back, small }) {
  const cls = 'btn secondary' + (small ? ' small' : '');
  if (guideId) return html`<p><a class="${cls}" href="/guide/${guideId}${d ? '?d=' + d : ''}">Tell me more</a></p>`;
  if (!guideOn) return '';
  return html`<form method="post" action="/guide" class="${small ? 'inline' : ''}" data-busy="Asking Claude… this can take up to a minute">${csrfField(csrf)}
    <input type="hidden" name="name" value="${name}"><input type="hidden" name="city" value="${city || ''}"><input type="hidden" name="country" value="${country || ''}">
    <input type="hidden" name="trip_type" value="${trip_type || ''}"><input type="hidden" name="back" value="${back}">${d ? html`<input type="hidden" name="d" value="${d}">` : ''}
    <button class="${cls}" type="submit">Tell me more</button>${small ? '' : html` <span class="muted">A travel guide from Claude</span>`}</form>`;
}

function guidePage({ user, csrf, g, dest, onMineId }) {
  const c = g.content;
  const where = [g.city && g.city.toLowerCase() !== g.name.toLowerCase() ? g.city : '', g.country].filter(Boolean).join(', ');
  return layout({ title: g.name, user, active: 'list', body: html`
<p><a href="${dest ? '/d/' + dest.id : '/ideas'}">← ${dest ? dest.name : 'Get ideas'}</a></p>
<h1>${g.name}</h1>
${where ? html`<p class="muted">${where}</p>` : ''}
<p>${onMineId ? html`<a class="btn secondary small" href="/d/${onMineId}">✓ On your list</a>`
  : html`<form method="post" action="/guide/${g.id}/add" class="inline">${csrfField(csrf)}<button class="btn small" type="submit">Add to my list</button></form>`}</p>
${g.photos.length ? html`<div class="guide-photos">${g.photos.map((ph) => html`<figure><img src="${String(ph.thumb).replace(/\/900px-/, '/960px-')}" alt="${g.name}" loading="lazy" referrerpolicy="no-referrer">
  <figcaption>${ph.caption ? html`<span class="cap">${ph.caption}</span>` : ''}
  ${ph.source === 'pexels' || ph.source === 'pixabay'
    ? html`<span class="credit">Photo: ${ph.artist_url ? html`<a href="${ph.artist_url}" rel="noopener" target="_blank">${ph.artist}</a>` : ph.artist} on <a href="${ph.page}" rel="noopener" target="_blank">${ph.source === 'pixabay' ? 'Pixabay' : 'Pexels'}</a></span>`
    : html`<span class="credit"><a href="${ph.page}" rel="noopener" target="_blank">${ph.artist}</a>${ph.license ? ', ' + ph.license : ''}, Wikimedia Commons</span>`}</figcaption></figure>`)}</div>` : ''}
<div class="card">
  <p>${c.summary}</p>
  <p><strong>Best time to go:</strong> ${c.best_time}</p>
  <p><strong>How long:</strong> ${c.suggested_days}</p>
</div>
<div class="card"><h2>Highlights</h2>
  <ul class="guide-list">${c.highlights.map((h) => html`<li><strong>${h.name}</strong>: ${h.why}</li>`)}</ul>
  ${dest && dest.mine ? html`<form method="post" action="/guide/${g.id}/copy">${csrfField(csrf)}<input type="hidden" name="d" value="${dest.id}">
    <button class="btn secondary small" type="submit">Add these to Highlights &amp; Attractions</button></form>` : ''}
</div>
<div class="card"><h2>Where to stay</h2><p>${c.where_to_stay}</p></div>
<div class="card"><h2>Getting there and around</h2><p>${c.getting_around}</p></div>
<div class="card"><h2>Tips</h2><ul class="guide-list">${c.tips.map((t) => html`<li>${t}</li>`)}</ul></div>
<p class="muted">Written by Claude and saved for everyone in the app. Check details like seasons, park passes and road closures before you go.</p>` });
}

function emailOffPage({ token, name }) {
  return layout({ title: 'Weekly email', body: html`
<h1>Turn off the weekly email?</h1>
<div class="card"><p>${name}, you'll stop getting the weekly My Bucket List email. You can turn it back on any time in Profile and settings.</p>
<form method="post" action="/email/off/${token}"><button class="btn" type="submit">Turn it off</button></form></div>` });
}

// The weekly email: a subject, a plain-text version and a simple HTML version (inline styles, since mail apps ignore stylesheets).
function weeklyEmail({ name, base, unsub, newDest, comments, visits, photos }) {
  // A short taste of each destination's Highlights & Attractions.
  const hl = (t) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > 160 ? x.slice(0, 157).replace(/\s+\S*$/, '') + '…' : x; };
  const starTxt = (n) => (n ? '★'.repeat(Number(n)) : '');
  const statusTxt = (d) => (d.status === 'been' ? `has been there ${starTxt(d.stars)}` : d.status === 'going' ? 'is going' : 'wants to go');
  const bits = [];
  if (newDest.length) bits.push(`${newDest.length} new destination${newDest.length === 1 ? '' : 's'}`);
  if (comments.length + visits.length) bits.push(`${comments.length + visits.length} note${comments.length + visits.length === 1 ? '' : 's'} on your list`);
  if (photos) bits.push(`${photos} new photo${photos === 1 ? '' : 's'}`);
  const subject = 'This week on My Bucket List: ' + bits.join(', ');
  const link = (id) => `${base}/d/${id}`;
  const lines = [`Hi ${name},`, '', 'Here is what is new in your circle this week.', ''];
  if (newDest.length) { lines.push('NEW ON FRIENDS\u2019 LISTS'); for (const d of newDest) { lines.push(`- ${d.name}${d.country ? ', ' + d.country : ''}: ${d.owner_name} ${statusTxt(d)}  ${link(d.id)}`); if (hl(d.notes)) lines.push(`  Highlights & Attractions: ${hl(d.notes)}`); } lines.push(''); }
  if (visits.length || comments.length) {
    lines.push('ON YOUR LIST');
    for (const v of visits) lines.push(`- ${v.who} has been to ${v.name} ${starTxt(v.stars)}  ${link(v.id)}`);
    for (const c of comments) lines.push(`- ${c.who} on ${c.name}: "${c.body}"  ${link(c.id)}`);
    lines.push('');
  }
  if (photos) lines.push(`${photos} new photo${photos === 1 ? '' : 's'} on friends\u2019 destinations.`, '');
  lines.push(`Open My Bucket List: ${base}/circle`, '', `Don't want these? Turn them off: ${unsub}`);
  const P = 'margin:0 0 12px;font:16px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#1f2a30';
  const H = 'margin:20px 0 8px;font:600 13px/1.4 -apple-system,Segoe UI,Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#5b6770';
  const A = 'color:#1d7a6b;font-weight:600;text-decoration:none';
  const body = html`<div style="max-width:560px;margin:0 auto;padding:20px;background:#ffffff">
<p style="${P};font-size:20px;font-weight:700">My Bucket List</p>
<p style="${P}">Hi ${name}, here is what is new in your circle this week.</p>
${newDest.length ? html`<p style="${H}">New on friends’ lists</p>${newDest.map((d) => html`<p style="${P}"><a style="${A}" href="${link(d.id)}">${d.name}</a>${d.country ? ', ' + d.country : ''}<br><span style="color:#5b6770">${d.owner_name} ${statusTxt(d)}</span>${hl(d.notes) ? html`<br><span style="font-size:14px"><strong>Highlights &amp; Attractions:</strong> ${hl(d.notes)}</span>` : ''}</p>`)}` : ''}
${visits.length || comments.length ? html`<p style="${H}">On your list</p>
  ${visits.map((v) => html`<p style="${P}">${v.who} has been to <a style="${A}" href="${link(v.id)}">${v.name}</a> <span style="color:#b26a1d">${starTxt(v.stars)}</span></p>`)}
  ${comments.map((c) => html`<p style="${P}">${c.who} on <a style="${A}" href="${link(c.id)}">${c.name}</a>: “${c.body}”</p>`)}` : ''}
${photos ? html`<p style="${P}">${photos} new photo${photos === 1 ? '' : 's'} on friends’ destinations.</p>` : ''}
<p style="margin:24px 0"><a href="${base}/circle" style="display:inline-block;background:#1d7a6b;color:#ffffff;padding:12px 20px;border-radius:10px;text-decoration:none;font:600 16px -apple-system,Segoe UI,Arial,sans-serif">Open My Bucket List</a></p>
<p style="${P};font-size:13px;color:#5b6770">You get this because you turned on the weekly email. <a style="color:#5b6770" href="${unsub}">Turn it off</a>.</p>
</div>`;
  return { subject, text: lines.join('\n'), html: String(body) };
}

module.exports = { setAssetVersion, emailOffPage, weeklyEmail, guidePage, ideasPage, ideasResultPage, ideasUsagePage,
  layout, messagePage, signedOutPage, invalidInvitePage, joinPage, setupPage, signinPage, invalidSigninPage, signinLinkPage, homePage, listPage,
  destinationPage, formPage, confirmDeletePage, peoplePage, inviteCreatedPage, confirmRemovePage,
  settingsPage, confirmDeleteAccountPage, confirmUnlinkPage, circlePage, photoViewerPage, suggestPage, groupPage, confirmDeleteGroupPage, recoverPage,
};

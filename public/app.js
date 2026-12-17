(function () {
  'use strict';
  var syncOp = null;
  // Show the "Been there" fields only when that status is chosen.
  var been = document.getElementById('been-fields');
  var when = document.getElementById('when-field');
  function syncStatus() {
    var checked = document.querySelector('input.js-status:checked');
    var s = checked ? checked.value : 'want';
    if (been) been.hidden = s !== 'been';
    // City and country stay tucked away for "Want to go" and open for trips you're taking or took.
    var more = document.getElementById('more-details');
    if (more && s !== 'want') more.open = true;
    if (typeof syncOp === 'function') syncOp();
    if (when) {
      when.hidden = s === 'want';
      var legend = document.getElementById('when-legend');
      if (legend) legend.textContent = (s === 'going' ? 'When are you going?' : 'When did you go?') + ' (optional)';
    }
  }
  document.addEventListener('change', function (e) {
    if (e.target && e.target.classList && e.target.classList.contains('js-status')) syncStatus();
  });
  syncStatus();

  // Trip types that need a company or resort name show that field, labelled for the trip type.
  var opField = document.getElementById('operator-field');
  var tripSel = document.getElementById('trip_type');
  if (opField && tripSel) {
    var labels = {};
    try { labels = JSON.parse(opField.getAttribute('data-labels') || '{}'); } catch (e) { labels = {}; }
    syncOp = function () {
      var l = labels[tripSel.value];
      var checked = document.querySelector('input.js-status:checked');
      var want = !checked || checked.value === 'want';
      opField.hidden = !l;
      if (l) document.getElementById('operator-label').textContent = l + (want ? ' (optional)' : ' (required)');
    };
    tripSel.addEventListener('change', syncOp);
    syncOp();
  }

  // Opened from the Home Screen: the "Put it on your Home Screen" card has done its job, so hide it for good.
  var tipForm = document.getElementById('home-tip-form');
  var standalone = window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (tipForm && standalone) {
    var tip = document.getElementById('home-tip');
    if (tip) tip.hidden = true;
    try { fetch(tipForm.action, { method: 'POST', body: new URLSearchParams(new FormData(tipForm)), credentials: 'same-origin' }); } catch (e) { /* the button still works */ }
  }

  // Changing the "Whose list" menu shows that list right away.
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.hasAttribute && t.hasAttribute('data-auto') && t.form) t.form.submit();
  });

  // Photo upload: shrink each picture on the phone (this also removes where it was taken), then send it.
  var picker = document.getElementById('photo-input');
  if (picker) {
    var statusEl = document.getElementById('upload-status');
    var say = function (t) { if (statusEl) statusEl.textContent = t; };
    var MAX = 1600;
    var shrink = function (file) {
      return new Promise(function (resolve, reject) {
        var draw = function (src, w, h) {
          var k = Math.min(1, MAX / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
          c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
          c.toBlob(function (b) { b ? resolve(b) : reject(new Error('shrink')); }, 'image/jpeg', 0.82);
        };
        if (window.createImageBitmap) {
          createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bm) { draw(bm, bm.width, bm.height); }, function () { reject(new Error('read')); });
        } else {
          var img = new Image(); var u = URL.createObjectURL(file);
          img.onload = function () { draw(img, img.naturalWidth, img.naturalHeight); URL.revokeObjectURL(u); };
          img.onerror = function () { reject(new Error('read')); };
          img.src = u;
        }
      });
    };
    picker.addEventListener('change', function () {
      var files = Array.prototype.slice.call(picker.files || []);
      if (!files.length) return;
      var done = 0, failed = [];
      picker.disabled = true;
      var next = function (i) {
        if (i >= files.length) {
          picker.disabled = false; picker.value = '';
          if (done) window.location.reload(); else say(failed[0] || 'Nothing was added.');
          return;
        }
        say('Adding photo ' + (i + 1) + ' of ' + files.length + '…');
        shrink(files[i]).then(function (blob) {
          return fetch(picker.getAttribute('data-upload'), { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'X-CSRF-Token': picker.getAttribute('data-csrf') }, body: blob, credentials: 'same-origin' });
        }).then(function (r) {
          if (r.ok) { done++; return; }
          return r.json().then(function (j) { failed.push(j && j.error ? j.error : 'That photo could not be added.'); }, function () { failed.push('That photo could not be added.'); });
        }).catch(function () { failed.push('A photo could not be read. Try a JPEG or PNG.'); }).then(function () { next(i + 1); });
      };
      next(0);
    });
  }

  // Copy and share buttons for invite links.
  var share = document.querySelector('[data-share]');
  if (share && navigator.share) share.hidden = false;
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-copy],[data-share]') : null;
    if (!t) return;
    var input = document.querySelector(t.getAttribute('data-copy') || t.getAttribute('data-share'));
    if (!input) return;
    var note = document.getElementById('copied');
    if (t.hasAttribute('data-copy')) {
      var done = function () { if (note) note.textContent = 'Copied.'; };
      var fallback = function () { input.focus(); input.select(); if (note) note.textContent = 'Press and hold the link to copy it.'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(done, fallback);
      else fallback();
    } else if (navigator.share) {
      navigator.share({ title: t.getAttribute('data-share-title') || 'Join my Bucket List', text: t.getAttribute('data-share-text') || 'Here is your private invite link:', url: input.value }).catch(function () {});
    }
  });
})();

// Forms that call Claude take a few seconds: show that something is happening and ignore a second tap.
(function () {
  document.addEventListener('submit', function (e) {
    var f = e.target;
    var msg = f.getAttribute && f.getAttribute('data-busy');
    if (!msg) return;
    if (f.getAttribute('data-sent')) { e.preventDefault(); return; }
    f.setAttribute('data-sent', '1');
    var b = f.querySelector('button[type=submit]');
    if (b) { b.textContent = msg; b.disabled = true; }
  });
})();

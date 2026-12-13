(function () {
  'use strict';
  // Show the "Been there" fields only when that status is chosen.
  var been = document.getElementById('been-fields');
  function syncStatus() {
    if (!been) return;
    var checked = document.querySelector('input.js-status:checked');
    been.hidden = !(checked && checked.value === 'been');
  }
  document.addEventListener('change', function (e) {
    if (e.target && e.target.classList && e.target.classList.contains('js-status')) syncStatus();
  });
  syncStatus();

  // Changing the "Whose list" menu shows that list right away.
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.hasAttribute && t.hasAttribute('data-auto') && t.form) t.form.submit();
  });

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
      navigator.share({ title: 'Join my Bucket List', text: 'Here is your private invite link:', url: input.value }).catch(function () {});
    }
  });
})();

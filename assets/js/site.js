// Rivetory Agent Desk: small, honest motion only.
// 1. The status pill shows the real time in Meridian, Idaho.
// 2. The flow strip cycles through one call being handled.

(function () {
  var clock = document.querySelector('[data-boise-clock]');
  if (clock) {
    var fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Boise',
      hour: 'numeric',
      minute: '2-digit'
    });
    var tick = function () { clock.textContent = fmt.format(new Date()); };
    tick();
    setInterval(tick, 30000);
  }

  var steps = document.querySelectorAll('[data-flow-step]');
  if (steps.length > 1) {
    var i = 0;
    var advance = function () {
      steps.forEach(function (s) { s.classList.remove('active'); });
      steps[i].classList.add('active');
      i = (i + 1) % steps.length;
    };
    advance();
    setInterval(advance, 2200);
  }

  var year = document.querySelector('[data-year]');
  if (year) { year.textContent = new Date().getFullYear(); }
})();

// Rivetory pilot form: self-serve start, no call needed.
// Submits to the Sitewhip mail endpoint (the verified sending path;
// rivetory.com is a verified Resend domain on the same account and this
// project holds no Resend key). On a failed submit the typed data stays
// in the form. On success the form hides, the confirmation shows, and
// the next open setup-call slots are offered inline when the Cal.com
// API key is configured; otherwise the embedded booker below is the
// fallback. One idempotency key is generated per form submission and
// reused across retries so a retry never double-books.
(function () {
  var form = document.getElementById('pilot-form');
  if (!form) return;

  var ENDPOINT = 'https://www.sitewhip.com/api/rivetory-pilot';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var idempotencyKey = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'rv-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  // One id per pilot request, shared by the intake store and the setup page.
  var pilotId = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'rv-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  var submitBtn = document.getElementById('pilot-submit');
  var errorBox = document.getElementById('pilot-error');
  var fields = ['company', 'name', 'mobile', 'email', 'area', 'techName', 'techNumber', 'booking'];

  function phoneOk(v) {
    var digits = String(v || '').replace(/\D/g, '');
    return digits.length >= 7 && digits.length <= 15;
  }

  function showFieldError(key, msg) {
    var el = document.getElementById('err-' + key);
    var input = form.elements[key === 'techName' ? 'techName' : key];
    if (el) { el.textContent = msg; el.hidden = false; }
    if (input && input.setAttribute) input.setAttribute('aria-invalid', 'true');
  }

  function clearErrors() {
    if (errorBox) errorBox.hidden = true;
    fields.forEach(function (key) {
      var el = document.getElementById('err-' + key);
      if (el) el.hidden = true;
    });
    form.querySelectorAll('[aria-invalid="true"]').forEach(function (n) {
      n.removeAttribute('aria-invalid');
    });
  }

  function values() {
    var v = {};
    fields.forEach(function (key) {
      if (key === 'booking') {
        var checked = form.querySelector('input[name="booking"]:checked');
        v.booking = checked ? checked.value : '';
      } else {
        v[key] = (form.elements[key] ? form.elements[key].value : '').trim();
      }
    });
    v.website = (form.elements.website ? form.elements.website.value : '').trim();
    return v;
  }

  function validate(v) {
    var bad = 0;
    if (v.company.length < 2) { showFieldError('company', 'Add your company name.'); bad++; }
    if (v.name.length < 2) { showFieldError('name', 'Add your name.'); bad++; }
    if (!phoneOk(v.mobile)) { showFieldError('mobile', 'Add a mobile number we can text, with area code.'); bad++; }
    if (!EMAIL_RE.test(v.email)) { showFieldError('email', 'Add an email address we can reply to.'); bad++; }
    if (v.area.length < 2) { showFieldError('area', 'Add the towns you cover.'); bad++; }
    if (v.techName.length < 2) { showFieldError('techName', 'Add your on-call tech\u2019s name.'); bad++; }
    if (!phoneOk(v.techNumber)) { showFieldError('techNumber', 'Add your on-call tech\u2019s number, with area code.'); bad++; }
    if (['visit', 'callback', 'both'].indexOf(v.booking) < 0) { showFieldError('booking', 'Pick how jobs should be booked.'); bad++; }
    return bad === 0;
  }

  function fmtSlot(iso) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        weekday: 'short', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZone: 'America/Boise'
      }).format(new Date(iso));
    } catch (e) { return iso; }
  }

  function offerSlots(v) {
    var offer = document.getElementById('slot-offer');
    var fallback = document.getElementById('slot-fallback');
    var list = document.getElementById('slot-list');
    var slotErr = document.getElementById('slot-error');
    fetch('/api/pilot-slots?days=7').then(function (r) {
      if (!r.ok) throw new Error('slots_unavailable');
      return r.json();
    }).then(function (data) {
      if (!data.ok || !data.slots || !data.slots.length) throw new Error('no_slots');
      offer.hidden = false;
      data.slots.slice(0, 6).forEach(function (slot) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'slot-btn';
        btn.textContent = fmtSlot(slot.start);
        btn.addEventListener('click', function () {
          list.querySelectorAll('.slot-btn').forEach(function (b) { b.disabled = true; });
          if (slotErr) slotErr.hidden = true;
          fetch('/api/pilot-book', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              start: slot.start, name: v.name, email: v.email,
              timeZone: 'America/Boise', company: v.company, mobile: v.mobile,
              idempotencyKey: idempotencyKey
            })
          }).then(function (r) { return r.json(); }).then(function (res) {
            if (!res.ok) throw new Error('book_failed');
            var booked = document.getElementById('slot-booked');
            booked.textContent = 'Your setup call is booked for ' + fmtSlot(res.booking.start) + '. A confirmation is on its way to ' + v.email + '.';
            booked.hidden = false;
            list.hidden = true;
          }).catch(function () {
            list.querySelectorAll('.slot-btn').forEach(function (b) { b.disabled = false; });
            if (slotErr) { slotErr.textContent = 'That time did not book. Pick another time, or book below.'; slotErr.hidden = false; }
          });
        });
        list.appendChild(btn);
      });
    }).catch(function () {
      if (fallback) fallback.hidden = false;
    });
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    clearErrors();
    var v = values();
    if (!validate(v)) {
      if (errorBox) {
        errorBox.textContent = 'A few details need a second look. They are marked below, and nothing you typed was lost.';
        errorBox.hidden = false;
      }
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Starting your pilot\u2026';
    // Store the request for the setup page (best effort; the email send
    // below is the source of truth, and this never blocks it).
    fetch('/api/desk-intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pilotId: pilotId, company: v.company, name: v.name, mobile: v.mobile, email: v.email, area: v.area, techName: v.techName, techNumber: v.techNumber, booking: v.booking })
    }).catch(function () { /* intake failure never blocks the pilot request */ });
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(v)
    }).then(function (r) {
      return r.json().then(function (data) { return { status: r.status, data: data }; });
    }).then(function (res) {
      if (!res.data || !res.data.ok) throw new Error((res.data && res.data.error) || 'send_failed');
      form.hidden = true;
      var success = document.getElementById('pilot-success');
      success.hidden = false;
      var setupLink = document.getElementById('desk-setup-link');
      var setupHref = document.getElementById('desk-setup-href');
      var setupNote = document.getElementById('desk-setup-note');
      if (setupLink && setupHref) {
        setupHref.href = '/desk-setup?pilot=' + encodeURIComponent(pilotId);
        setupLink.hidden = false;
      }
      if (setupNote) setupNote.hidden = false;
      success.scrollIntoView({ behavior: 'smooth', block: 'start' });
      offerSlots(v);
    }).catch(function () {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Start my free pilot \u2192';
      if (errorBox) {
        errorBox.textContent = 'That did not send. Check your connection and try again. Nothing you typed was lost.';
        errorBox.hidden = false;
      }
    });
  });

  // Cal.com inline booker (secondary path). Loads only when the embed
  // target exists on this page.
  var calTarget = document.getElementById('cal-embed');
  if (calTarget) {
    var tries = 0;
    var initCal = function () {
      if (window.Cal) {
        try { window.Cal('inline', { elementOrSelector: '#cal-embed', calLink: 'calvin-thurman-y4ifok/intro', layout: 'month_view' }); } catch (e) { /* embed failure never blocks the form */ }
      } else if (tries < 20) {
        tries++;
        setTimeout(initCal, 250);
      }
    };
    initCal();
  }
})();

// BROWSER SCRIPT — runs inside a GitHub PAGE via Playwright's
// `page.addInitScript`, never inside this repo's Node process. `window`,
// `document`, and `location` below are the page's own globals.
//
// Submits a fixed-length code form the moment a WHOLE code is in it, however
// it got there. GitHub's own pages do not submit on the last character, so a
// correct code (typed by the vowen script, or by the operator) sits waiting
// for a click somebody has to notice.
//
// TWO callers substitute this one file, because the two screens differ only
// in numbers and names: the device-login form (8 characters, `/login/device`)
// and the two-factor form (6 characters, GitHub's OTP paths). Keeping one
// watcher means the safety rules below — submit once, own form only, allowed
// paths only — are written once and cannot drift apart between them.
//
// The `__..._TOKEN__` placeholders are substituted by `formAutoSubmitSource()`
// in gh-form-auto-submit.mts before injection — this file has no build step
// and no bundler, so plain string replacement is how the Node-side constants
// (flag, code length, selectors, allowed paths) reach it.
;(() => {
  const FLAG = __FLAG_TOKEN__
  if (window[FLAG]) {
    return
  }
  window[FLAG] = true
  const LENGTH = __LENGTH_TOKEN__
  const FIELD = __FIELD_TOKEN__
  const BOXES = __BOXES_TOKEN__
  const PATHS = __PATHS_TOKEN__
  const alnum = value =>
    String(value == null ? '' : value).replace(/[^A-Za-z0-9]/g, '')
  // A control the operator can actually type into. A hidden or disabled input
  // still answers a selector, and one carrying a stale value made the
  // whole-code test pass while visible boxes were still empty.
  const usable = el => {
    if (!el || el.disabled || el.type === 'hidden') {
      return false
    }
    if (
      el.hidden ||
      (el.getAttribute && el.getAttribute('aria-hidden') === 'true')
    ) {
      return false
    }
    return true
  }
  const codeInputs = () => {
    const boxes = Array.from(document.querySelectorAll(BOXES)).filter(usable)
    // BOXES are probed FIRST. GitHub puts autocomplete="one-time-code" on the
    // first box of its split layout, and that attribute is in FIELD, so a
    // field-first probe returned ONE box whose capacity is a single character.
    // The whole-code test then compared 1 against 6 and never passed, so the
    // watcher sat inert on exactly the screen it exists for.
    if (boxes.length >= LENGTH) {
      return boxes.slice(0, LENGTH)
    }
    const single = document.querySelector(FIELD)
    return usable(single) ? [single] : []
  }
  // Whole means whole. The split layout needs EVERY box filled; summing their
  // lengths let one box holding a pasted string stand in for the rest, which
  // submits a partial code and navigates the operator off the screen they were
  // still typing into.
  const wholeCode = inputs => {
    if (inputs.length === 1) {
      return alnum(inputs[0].value).length === LENGTH
    }
    if (inputs.length !== LENGTH) {
      return false
    }
    for (let i = 0; i < inputs.length; i += 1) {
      if (alnum(inputs[i].value).length !== 1) {
        return false
      }
    }
    return true
  }
  // Whole SEGMENTS. A plain prefix test on '/login/device' also matches
  // /login/device-verification, GitHub's email-code screen, which is a
  // different form with a different code length.
  const pathAllowed = here => {
    for (let i = 0; i < PATHS.length; i += 1) {
      const prefix = PATHS[i]
      if (here === prefix || here.indexOf(prefix + '/') === 0) {
        return true
      }
    }
    return false
  }
  // How long to keep waiting for the submit control to come alive, and how
  // often to look. GitHub renders Verify DISABLED and enables it from its own
  // handler, which runs after the keystroke that completed the code.
  const ENABLE_WAIT_MS = 4000
  const ENABLE_POLL_MS = 100
  let submitted = false
  let waiting = false
  const enabled = function (el) {
    return !!el && !el.disabled && el.getAttribute('aria-disabled') !== 'true'
  }
  // Every control that could submit the code, whether or not a form owns the
  // input. GitHub's two-factor screen renders a Verify button that is not a
  // `type="submit"` inside a `<form>`, so a form-only search found nothing and
  // the watcher sat silent on the screen it exists for: the operator typed six
  // digits and still pressed Verify by hand.
  const submitControls = function (form) {
    if (form) {
      const owned = form.querySelectorAll(
        'button[type="submit"], input[type="submit"]',
      )
      if (owned.length) {
        return owned
      }
    }
    return Array.from(
      document.querySelectorAll('button, input[type="submit"]'),
    ).filter(function (el) {
      if (!usable(el)) {
        return false
      }
      const label = String(el.value || el.textContent || '').trim()
      return /^verify\b/i.test(label)
    })
  }
  // Click the code's submit control as soon as it is live, waiting for it if
  // it is not yet. Falls back to requestSubmit, which submits a form whether
  // or not a submit BUTTON is enabled.
  const clickWhenReady = function (form, waited) {
    if (submitted) {
      return
    }
    const controls = submitControls(form)
    for (let i = 0; i < controls.length; i += 1) {
      if (enabled(controls[i])) {
        submitted = true
        controls[i].click()
        return
      }
    }
    if (waited < ENABLE_WAIT_MS) {
      setTimeout(function () {
        clickWhenReady(form, waited + ENABLE_POLL_MS)
      }, ENABLE_POLL_MS)
      return
    }
    // The control never came alive. Submitting the form directly is the same
    // act the operator's click would have performed. Only a form can do this,
    // so a form-less screen simply stops here rather than throwing.
    if (form && typeof form.requestSubmit === 'function') {
      submitted = true
      form.requestSubmit()
    }
  }
  const submitIfWhole = function () {
    // `submitted` latches the ACT; `waiting` latches the attempt, so a poll
    // already running is not restarted by each further keystroke. Latching the
    // act before the click is what broke this before: a click on a disabled
    // Verify is a no-op, and the one shot was spent on it.
    if (submitted || waiting) {
      return
    }
    if (!pathAllowed(String(window.location.pathname || ''))) {
      return
    }
    const inputs = codeInputs()
    if (!inputs.length || !wholeCode(inputs)) {
      return
    }
    // The form that OWNS the code field, so the control clicked is that
    // form's own submit and never a Cancel that happens to come first in
    // the DOM. A null form is not a dead end: some screens render the code
    // input outside any form, and `submitControls` falls back to a Verify
    // button by label.
    const form = inputs[0].form || inputs[0].closest('form')
    waiting = true
    clickWhenReady(form, 0)
  }
  document.addEventListener('input', submitIfWhole, true)
  // `change` covers a control that commits its value on blur rather than per
  // keystroke.
  document.addEventListener('change', submitIfWhole, true)

  // A password manager fills the field by ASSIGNING `value`, which fires no
  // input or change event at all — the operator then sits on a complete code
  // watching nothing happen, which is the case this whole watcher exists for.
  // GitHub's own `js-verification-code-input-auto-submit` misses it for the
  // same reason. Polling is the only way to see an assignment.
  //
  // Cheap and self-limiting: `submitIfWhole` returns on the first check
  // unless the path matches AND the code is complete, and it sets `waiting`
  // once it fires, so the interval is a few property reads per tick and stops
  // mattering the moment it submits.
  // How often to look. 250ms is under the ~400ms a person notices as lag, so
  // the submit reads as instant, while still being 4 reads a second rather
  // than 60 — this runs on every allowed page, filled or not.
  const POLL_MS = 250

  // How long to keep looking, as a TICK COUNT: 10 minutes of wall clock
  // divided by the tick interval. Expressed as the division rather than the
  // product (2400) so the window stays 10 minutes when POLL_MS is retuned,
  // instead of silently becoming 10 minutes times the ratio.
  //
  // Ten minutes is the operator's window to reach an authenticator app,
  // deliberately longer than the ~30s TOTP step so a code that expires
  // mid-reach still gets its successor auto-submitted. It also bounds the
  // timer: an abandoned tab stops polling instead of holding a live interval
  // for the life of the browser.
  const POLL_LIMIT = (10 * 60 * 1000) / POLL_MS
  let polls = 0
  const poll = setInterval(() => {
    polls += 1
    if (waiting || polls > POLL_LIMIT) {
      clearInterval(poll)
      return
    }
    submitIfWhole()
  }, POLL_MS)
})()

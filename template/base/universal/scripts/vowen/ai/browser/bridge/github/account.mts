export function githubContinueAccountPage(expectedLogin: string) {
  // /login/device redirects a signed-in operator to select_account, and the
  // Continue form there posts back to that same path.
  const DEVICE_PICKER_PATHS = ['/login/device', '/login/device/select_account']

  interface AccountCandidate {
    __proto__: null
    control: HTMLButtonElement | HTMLInputElement
    form: HTMLFormElement | null
    identity?: HTMLElement | undefined
    login: string
  }

  function visible(element: Element) {
    return Boolean(element.getClientRects().length)
  }
  function label(element: HTMLButtonElement | HTMLInputElement) {
    return `${element.textContent || ''} ${element.value}`
      .replace(/\s+/g, ' ')
      .trim()
  }
  function githubLogin(value: string) {
    const login = value.replace(/^@/, '').trim()
    const parts = login.split('-')
    return login.length <= 39 &&
      parts.every(part => /^[A-Za-z0-9]+$/.test(part))
      ? login
      : ''
  }
  function directCandidate(
    control: HTMLButtonElement | HTMLInputElement,
  ): AccountCandidate | undefined {
    const displayed = label(control)
    const normalized = displayed.toLowerCase()
    const prefixes = ['continue as ', 'use this account ', 'use this account: ']
    const prefix = prefixes.find(value => normalized.startsWith(value))
    if (!prefix) {
      return undefined
    }
    return {
      __proto__: null,
      control,
      form: control.form,
      login: githubLogin(displayed.slice(prefix.length)),
    }
  }
  function identityLogin(identity: HTMLElement) {
    const displayed = githubLogin(identity.textContent || '')
    const metadata = githubLogin(
      identity.getAttribute('data-login') ||
        identity.getAttribute('data-username') ||
        '',
    )
    return displayed &&
      (!metadata || metadata.toLowerCase() === displayed.toLowerCase())
      ? displayed
      : ''
  }
  function identityForms(identity: HTMLElement) {
    const nearestForm = identity.closest<HTMLFormElement>('form')
    if (nearestForm) {
      return [nearestForm]
    }
    const wrapper = identity.closest<HTMLElement>(
      '[data-login],[data-username],[role="listitem"],.Box-row',
    )
    return wrapper ? [...wrapper.querySelectorAll<HTMLFormElement>('form')] : []
  }
  function scopedCandidates(identity: HTMLElement): AccountCandidate[] {
    const login = identityLogin(identity)
    return identityForms(identity).flatMap(form =>
      [
        ...form.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
          'button,input[type="submit"]',
        ),
      ]
        .filter(control => /^continue$/i.test(label(control)))
        .map(control => ({
          __proto__: null,
          control,
          form,
          identity,
          login,
        })),
    )
  }
  function validFormTarget(
    form: HTMLFormElement,
    control: HTMLButtonElement | HTMLInputElement,
  ) {
    const effectiveMethod = (
      control.getAttribute('formmethod') ||
      form.getAttribute('method') ||
      'get'
    ).toLowerCase()
    const effectiveAction =
      control.getAttribute('formaction') ||
      form.getAttribute('action') ||
      location.pathname
    let actionUrl: URL | undefined
    try {
      actionUrl = new URL(effectiveAction, document.baseURI)
    } catch {
      return false
    }
    return (
      effectiveMethod === 'post' &&
      actionUrl.origin === 'https://github.com' &&
      DEVICE_PICKER_PATHS.includes(actionUrl.pathname)
    )
  }
  function formIsBounded(
    form: HTMLFormElement,
    control: HTMLButtonElement | HTMLInputElement,
  ) {
    const formElements = [...form.elements]
    const formControls = formElements.filter(
      element =>
        element instanceof HTMLElement &&
        element.matches('button,input[type="submit"]'),
    )
    const visibleFields = formElements.filter(
      element =>
        element instanceof HTMLElement &&
        element.matches('input,textarea,select') &&
        visible(element) &&
        !['hidden', 'submit'].includes(
          (element.getAttribute('type') || '').toLowerCase(),
        ),
    )
    return (
      formControls.length === 1 &&
      formControls[0] === control &&
      visibleFields.length === 0
    )
  }
  function safeCandidate(candidate: AccountCandidate) {
    const { control, form } = candidate
    const body = document.body?.innerText || ''
    return (
      Boolean(form) &&
      control.form === form &&
      validFormTarget(form!, control) &&
      formIsBounded(form!, control) &&
      // Permission and challenge copy cannot identify an account picker.
      !/authorize .* access|permissions? requested|review permissions|verification code|two-factor|2fa|passkey|password|security key/i.test(
        body,
      ) &&
      visible(control) &&
      (candidate.identity === undefined || visible(candidate.identity))
    )
  }

  if (
    location.origin !== 'https://github.com' ||
    !DEVICE_PICKER_PATHS.includes(location.pathname)
  ) {
    return { __proto__: null, state: 'not-applicable' }
  }
  const directCandidates = [
    ...document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      'button,input[type="submit"]',
    ),
  ].flatMap(control => {
    const candidate = directCandidate(control)
    return candidate ? [candidate] : []
  })
  const identityElements = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-login], [data-username], main strong, main .css-truncate-target',
    ),
  ]
  const candidates = [
    ...directCandidates,
    ...identityElements.flatMap(scopedCandidates),
  ]
  // One control reached through both the direct label and its identity wrapper
  // is one account, and the sole-candidate rule below counts controls.
  const uniqueCandidates = candidates.filter(
    (candidate, index) =>
      candidates.findIndex(other => other.control === candidate.control) ===
      index,
  )
  if (uniqueCandidates.length === 0) {
    return { __proto__: null, state: 'not-applicable' }
  }
  // A caller with no login to match still clears a picker offering exactly one
  // account; two or more accounts is a choice only the operator can make.
  const matchingCandidates = expectedLogin
    ? uniqueCandidates.filter(
        candidate =>
          candidate.login.toLowerCase() === expectedLogin.toLowerCase(),
      )
    : uniqueCandidates
  if (matchingCandidates.length !== 1) {
    return { __proto__: null, state: 'human' }
  }
  const candidate = matchingCandidates[0]!
  if (!safeCandidate(candidate)) {
    return { __proto__: null, state: 'human' }
  }
  if (
    candidate.control.disabled ||
    candidate.control.getAttribute('aria-disabled') === 'true'
  ) {
    return { __proto__: null, state: 'waiting-enabled' }
  }
  candidate.control.scrollIntoView({ block: 'center' })
  candidate.control.click()
  return { __proto__: null, state: 'advanced', transition: 'account' }
}

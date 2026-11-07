import type { GithubDeviceApplication } from '../protocol.mts'

export async function githubDevicePageStep(
  code: string,
  org: string,
  options: {
    readonly application?: GithubDeviceApplication | undefined
    readonly expectedLogin?: string | undefined
    readonly resumeDevice?: boolean | undefined
  } = {},
) {
  const { application = 'github', expectedLogin } = options
  function expectedAccountMismatch(login: string) {
    return Boolean(
      expectedLogin &&
      login &&
      login.toLowerCase() !== expectedLogin.toLowerCase(),
    )
  }
  function isAuthorizationLabel(label: string) {
    return application === 'copilot'
      ? /^authorize github copilot$/iu.test(label)
      : /^authorize github(?: cli)?$/iu.test(label)
  }
  function isOrganizationLabel(label: string) {
    return Boolean(org && normalizedLabel(label) === normalizedLabel(org))
  }
  function isVisible(element: Element | undefined) {
    return Boolean(element && element.getClientRects().length)
  }
  function normalizedLabel(value: string) {
    return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase()
  }
  function isOrganizationControl(element: Element, label: string) {
    if (!org) {
      return false
    }
    const expected = normalizedLabel(org)
    const bound = ['data-organization', 'data-org', 'data-org-name']
      .map(attribute => element.getAttribute(attribute))
      .find(value => value !== null)
    return bound !== undefined
      ? normalizedLabel(bound) === expected
      : normalizedLabel(label) === expected
  }
  function deviceCodeResult() {
    if (
      location.origin !== 'https://github.com' ||
      location.pathname !== '/login/device'
    ) {
      return undefined
    }
    const single = document.querySelector(
      'input[name="user_code"], input#user-code, input#user_code',
    )
    const boxes = [
      ...document.querySelectorAll<HTMLInputElement>(
        'input[autocomplete="one-time-code"], form input[maxlength="1"]',
      ),
    ].filter(isVisible)
    if (single instanceof HTMLInputElement && isVisible(single)) {
      single.value = `${code.slice(0, 4)}-${code.slice(4)}`
      single.dispatchEvent(new Event('input', { bubbles: true }))
      single.form?.requestSubmit()
      return { __proto__: null, state: 'advanced', transition: 'device-code' }
    }
    if (boxes.length < 8) {
      return undefined
    }
    for (let index = 0; index < 8; index += 1) {
      const box = boxes[index]!
      box.value = code[index]!
      box.dispatchEvent(new Event('input', { bubbles: true }))
    }
    boxes[0]!.form?.requestSubmit()
    return { __proto__: null, state: 'advanced', transition: 'device-code' }
  }
  function sigilAppHrefMatches(href: string) {
    let url: URL
    try {
      url = new URL(href, location.origin)
    } catch {
      return false
    }
    const segments = url.pathname.split('/')
    const uuidParts = (segments[2] || '').split('-')
    const uuidLengths = [8, 4, 4, 4, 12]
    return (
      url.origin === location.origin &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      segments.length === 4 &&
      segments[1] === 'app' &&
      segments[3] === 'saml' &&
      uuidParts.length === 5 &&
      uuidParts.every(
        (part, index) =>
          part.length === uuidLengths[index] && !/[^0-9a-f]/iu.test(part),
      )
    )
  }
  function sigilAppResult() {
    if (
      !['https://sigil.app', 'https://www.sigil.app'].includes(location.origin)
    ) {
      return undefined
    }
    const candidates = [
      ...document.querySelectorAll<HTMLAnchorElement>('a[href]'),
    ].filter(element => {
      if (
        !isVisible(element) ||
        !['github', 'github github'].includes(
          normalizedLabel(element.textContent || ''),
        )
      ) {
        return false
      }
      return sigilAppHrefMatches(element.getAttribute('href') || '')
    })
    if (candidates.length !== 1) {
      return candidates.length
        ? { __proto__: null, challenge: 'ambiguity', state: 'human' }
        : undefined
    }
    const candidate = candidates[0]!
    if (
      candidate.getAttribute('aria-disabled') === 'true' ||
      candidate.hasAttribute('disabled')
    ) {
      return { __proto__: null, state: 'waiting-enabled' }
    }
    candidate.scrollIntoView({ block: 'center' })
    candidate.click()
    return { __proto__: null, state: 'advanced', transition: 'sigil-app' }
  }
  function resumeDeviceResult(login: string) {
    const segments = location.pathname.split('/')
    if (
      !options.resumeDevice ||
      location.origin !== 'https://github.com' ||
      segments.length !== 3 ||
      segments[1] !== 'enterprises' ||
      !segments[2] ||
      !expectedLogin ||
      !login ||
      expectedAccountMismatch(login)
    ) {
      return undefined
    }
    location.assign('https://github.com/login/device?skip_account_picker=true')
    return { __proto__: null, state: 'advanced', transition: 'resume-device' }
  }
  function transitionForLabel(label: string) {
    if (/sigil/i.test(label)) {
      return 'sigil'
    }
    if (isAuthorizationLabel(label)) {
      return 'authorize'
    }
    if (isOrganizationLabel(label)) {
      return 'organization'
    }
    if (/authorize/i.test(label)) {
      return 'authorize'
    }
    if (/verify/i.test(label)) {
      return 'verify'
    }
    return 'continue'
  }
  function forwardControlResult(safeOnly: boolean) {
    const controls = [
      ...document.querySelectorAll<
        HTMLAnchorElement | HTMLButtonElement | HTMLInputElement
      >('button,a,input[type="submit"]'),
    ].filter(isVisible)
    const accountControls = controls.filter(element =>
      /continue as|use this account/i.test(
        `${element.textContent || ''} ${element instanceof HTMLInputElement ? element.value : ''}`,
      ),
    )
    const matchingControl = controls.find(element => {
      const label =
        `${element.textContent || ''} ${element instanceof HTMLInputElement ? element.value : ''}`.trim()
      const safe =
        isAuthorizationLabel(label) ||
        /sign in with sigil/i.test(label) ||
        isOrganizationControl(element, label)
      return safeOnly ? safe : /^(?:continue|verify)$/i.test(label)
    })
    const matchingAccounts = expectedLogin
      ? accountControls.filter(element => {
          const label =
            `${element.textContent || ''} ${element instanceof HTMLInputElement ? element.value : ''}`.trim()
          // Match the complete account label and capture only its GitHub login.
          const login =
            /^(?:continue as|use this account:?)[ ]+@?(?<login>[A-Za-z0-9-]+)$/iu.exec(
              label,
            )?.groups?.['login']
          return login?.toLowerCase() === expectedLogin.toLowerCase()
        })
      : accountControls
    if (safeOnly && accountControls.length && matchingAccounts.length !== 1) {
      return { __proto__: null, challenge: 'ambiguity', state: 'human' }
    }
    const chosen =
      safeOnly && matchingAccounts.length === 1
        ? matchingAccounts[0]
        : matchingControl
    if (!chosen) {
      return undefined
    }
    chosen.scrollIntoView({ block: 'center' })
    const label =
      `${chosen.textContent || ''} ${chosen instanceof HTMLInputElement ? chosen.value : ''}`.trim()
    if (
      ('disabled' in chosen && chosen.disabled) ||
      chosen.getAttribute('aria-disabled') === 'true'
    ) {
      return { __proto__: null, state: 'waiting-enabled' }
    }
    chosen.click()
    return {
      __proto__: null,
      state: 'advanced',
      transition: transitionForLabel(label),
    }
  }
  function humanChallengeResult() {
    const otpInputs = document.querySelectorAll<HTMLInputElement>(
      'input[autocomplete="one-time-code"],input[name*="otp" i]',
    )
    if ([...otpInputs].some(isVisible)) {
      return { __proto__: null, challenge: 'otp', state: 'human' }
    }
    const challengePatterns: ReadonlyArray<readonly [RegExp, string]> = [
      [/single sign-on|\bsso\b/i, 'sso'],
      [/touch id/i, 'touch-id'],
      [/passkey|security key/i, 'passkey'],
      [
        /two-factor|\b2fa\b|one-time password|authentication code|verification code|authenticator/i,
        'otp',
      ],
    ]
    for (
      let index = 0, { length } = challengePatterns;
      index < length;
      index += 1
    ) {
      const { 0: pattern, 1: challenge } = challengePatterns[index]!
      if (pattern.test(body)) {
        return { __proto__: null, challenge, state: 'human' }
      }
    }
    return undefined
  }
  const body = document.body?.innerText || ''
  if (
    ![
      'https://github.com',
      'https://sigil.app',
      'https://www.sigil.app',
    ].includes(location.origin)
  ) {
    return { __proto__: null, challenge: 'ambiguity', state: 'human' }
  }
  const login =
    document.querySelector<HTMLMetaElement>('meta[name="user-login"]')
      ?.content || ''
  if (expectedAccountMismatch(login)) {
    return { __proto__: null, challenge: 'ambiguity', state: 'human' }
  }
  if (
    location.pathname === '/login/device/success' ||
    /Congratulations, you're all set|Device activated|You're all set/i.test(
      body,
    )
  ) {
    return { __proto__: null, login, state: 'verified' }
  }
  function advanceResult() {
    return (
      resumeDeviceResult(login) ||
      deviceCodeResult() ||
      sigilAppResult() ||
      forwardControlResult(true) ||
      humanChallengeResult() ||
      forwardControlResult(false) || { __proto__: null, state: 'waiting' }
    )
  }
  return advanceResult()
}

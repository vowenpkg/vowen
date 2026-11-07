import type { BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'
import { ownedTab } from './state.mts'
import {
  BROWSER_AUTH_ACTION_POLICIES,
  BROWSER_AUTH_COMMANDS,
  MCP_BROWSER_AUTH_ORIGINS,
} from '../protocol.mts'

function browserOtpAllowedOrigins(session: BrowserBridgeSession) {
  const expectedOrigin = new URL(session.target).origin
  const command = BROWSER_AUTH_COMMANDS.find(
    candidate => candidate === session.authCommand,
  )
  if (!command) {
    return [expectedOrigin]
  }
  if (command === 'mcp:auth') {
    return (
      Object.values(MCP_BROWSER_AUTH_ORIGINS).find(origins =>
        origins.includes(expectedOrigin),
      ) ?? [expectedOrigin]
    )
  }
  const origins = BROWSER_AUTH_ACTION_POLICIES[command].origins
  return origins.includes(expectedOrigin) ? origins : [expectedOrigin]
}

export async function browserOtpSubmit(session: BrowserBridgeSession) {
  const tab = await ownedTab(session)
  const allowedOrigins = browserOtpAllowedOrigins(session)
  const autofill =
    session.authCommand === 'mcp:auth' &&
    Object.values(MCP_BROWSER_AUTH_ORIGINS).some(origins =>
      origins.includes(new URL(session.target).origin),
    )
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [allowedOrigins, { autofill }],
    target: { tabId: tab.id! },
    func: async (
      origins: readonly string[],
      options: { autofill?: boolean | undefined } = {},
    ) => {
      const opts = { __proto__: null, ...options } as typeof options
      const originAllowed = () => origins.includes(location.origin)
      if (!originAllowed()) {
        return { __proto__: null, challenge: 'ambiguity', state: 'human' }
      }
      const visible = (element: Element) =>
        Boolean(element.getClientRects().length)
      const findFields = () =>
        [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[autocomplete="one-time-code"],input[name*="otp" i],input[id*="otp" i],input[name*="verification" i],input[id*="verification" i],input[aria-label*="verification code" i],input[placeholder="XXXXXX" i]',
          ),
          ...[...document.querySelectorAll<HTMLLabelElement>('label')]
            .filter(
              candidate =>
                visible(candidate) &&
                candidate.textContent?.trim().replace(/\s+/gu, ' ') ===
                  'Enter the verification code',
            )
            .map(candidate => candidate.control)
            .filter(
              (candidate): candidate is HTMLInputElement =>
                candidate instanceof HTMLInputElement,
            ),
        ].filter((candidate, index, candidates) => {
          return visible(candidate) && candidates.indexOf(candidate) === index
        })
      const fields = findFields()
      if (fields.length > 1) {
        return { __proto__: null, challenge: 'ambiguity', state: 'human' }
      }
      const field = fields[0]
      if (!field) {
        return { __proto__: null, state: 'waiting' }
      }
      const page = globalThis as unknown as Record<string, unknown>
      const watcherKey = '__socketKeelOtpWatcher'
      const previous = page[watcherKey] as { cleanup: () => void } | undefined
      previous?.cleanup()
      const form = field.form
      if (!form) {
        return { __proto__: null, challenge: 'otp', state: 'human' }
      }
      const submitControls = () =>
        [
          ...form.querySelectorAll<HTMLElement>(
            'button:not([type]),button[type="submit"],input[type="submit"]',
          ),
        ].filter(control => Boolean(control.getClientRects().length))
      const controlLabel = (control: HTMLElement) =>
        `${control.textContent || ''} ${'value' in control ? control.value : ''}`
          .trim()
          .replace(/\s+/gu, ' ')
      const findSubmitControl = () => {
        const controls = submitControls().filter(control =>
          /^(?:confirm|continue|submit|verify)$/iu.test(controlLabel(control)),
        )
        return controls.length === 1 ? controls[0] : undefined
      }
      if (
        typeof form.requestSubmit !== 'function' ||
        !findSubmitControl() ||
        field.disabled ||
        field.getAttribute('aria-disabled') === 'true'
      ) {
        return { __proto__: null, challenge: 'otp', state: 'human' }
      }
      let editRevision = 0
      let active = true
      let pending: ReturnType<typeof globalThis.setTimeout> | undefined
      const deadline = Date.now() + 120_000
      const fieldReady = (revision: number, value: string) => {
        const currentFields = findFields()
        return (
          revision === editRevision &&
          field.value === value &&
          currentFields.length === 1 &&
          currentFields[0] === field &&
          field.form === form &&
          field.isConnected &&
          !field.disabled &&
          field.getAttribute('aria-disabled') !== 'true'
        )
      }
      const submit = (revision: number, value: string) => {
        pending = undefined
        const submitControl = findSubmitControl()
        if (!active || Date.now() >= deadline || !originAllowed()) {
          watcher.cleanup()
          return
        }
        if (
          !fieldReady(revision, value) ||
          !submitControl ||
          !submitControl.isConnected ||
          !submitControl.getClientRects().length ||
          ('disabled' in submitControl && submitControl.disabled) ||
          submitControl.getAttribute('aria-disabled') === 'true'
        ) {
          return
        }
        if (
          value.length !== 6 ||
          !/^[0-9]{6}$/u.test(value) ||
          (typeof form.checkValidity === 'function' && !form.checkValidity())
        ) {
          return
        }
        watcher.cleanup()
        form.requestSubmit(submitControl)
      }
      const onInput = () => {
        editRevision += 1
        if (pending !== undefined) {
          globalThis.clearTimeout(pending)
          pending = undefined
        }
        if (!originAllowed()) {
          watcher.cleanup()
          return
        }
        if (field.value.length !== 6 || !/^[0-9]{6}$/u.test(field.value)) {
          return
        }
        const revision = editRevision
        const value = field.value
        pending = globalThis.setTimeout(() => submit(revision, value), 0)
      }
      const watcher: {
        cleanup: () => void
        timeout?: ReturnType<typeof globalThis.setTimeout> | undefined
      } = {
        cleanup: () => {
          active = false
          if (pending !== undefined) {
            globalThis.clearTimeout(pending)
          }
          globalThis.clearTimeout(watcher.timeout)
          globalThis.removeEventListener('pagehide', watcher.cleanup)
          field.removeEventListener('input', onInput)
          field.removeEventListener('change', onInput)
          if (page[watcherKey] === watcher) {
            delete page[watcherKey]
          }
        },
      }
      watcher.timeout = globalThis.setTimeout(() => watcher.cleanup(), 120_000)
      page[watcherKey] = watcher
      globalThis.addEventListener('pagehide', watcher.cleanup, { once: true })
      field.focus()
      async function autofillOtpField(otpField: HTMLInputElement) {
        if (otpField.value.length !== 0) {
          return true
        }
        const identities = new Set(
          [
            ...document.querySelectorAll<HTMLInputElement>(
              'input[autocomplete="username"],input[type="email"],input[name="username"],input[name="email"],input[name="login"]',
            ),
          ]
            .filter(candidate => visible(candidate) && candidate.value.trim())
            .map(candidate => candidate.value.trim().toLocaleLowerCase()),
        )
        if (identities.size !== 1) {
          return false
        }
        const identity = [...identities][0]!
        otpField.click()
        await new Promise(resolve => globalThis.setTimeout(resolve, 350))
        if (
          !originAllowed() ||
          !otpField.isConnected ||
          otpField.form !== form
        ) {
          return false
        }
        const suggestions = [
          ...document.querySelectorAll<HTMLElement>(
            'com-1password-inline-menu,com-1password-button,[data-1password]',
          ),
        ]
          .filter(visible)
          .flatMap(host =>
            host.shadowRoot
              ? [
                  ...host.shadowRoot.querySelectorAll<HTMLElement>(
                    'button,[role="option"]',
                  ),
                ].filter(candidate => {
                  const label =
                    `${candidate.getAttribute('aria-label') || ''} ${candidate.textContent || ''}`.toLocaleLowerCase()
                  const tokens = label.split(/\s+/u)
                  return (
                    visible(candidate) &&
                    !('disabled' in candidate && candidate.disabled) &&
                    candidate.getAttribute('aria-disabled') !== 'true' &&
                    candidate.getAttribute('data-account-name')?.trim() ===
                      'Keel' &&
                    tokens.includes(identity) &&
                    (tokens.includes(new URL(location.origin).hostname) ||
                      tokens.includes(location.origin))
                  )
                })
              : [],
          )
        if (suggestions.length !== 1) {
          return false
        }
        suggestions[0]!.click()
        await new Promise(resolve => globalThis.setTimeout(resolve, 350))
        if (
          !originAllowed() ||
          !otpField.isConnected ||
          otpField.form !== form ||
          !/^[0-9]{6}$/u.test(otpField.value)
        ) {
          return false
        }
        return true
      }
      if (opts.autofill && !(await autofillOtpField(field))) {
        watcher.cleanup()
        return { __proto__: null, challenge: 'ambiguity', state: 'human' }
      }
      field.addEventListener('input', onInput)
      field.addEventListener('change', onInput)
      if (field.value.length === 6 && /^[0-9]{6}$/u.test(field.value)) {
        const revision = editRevision
        const value = field.value
        pending = globalThis.setTimeout(() => submit(revision, value), 0)
      }
      return { __proto__: null, challenge: 'otp', state: 'human' }
    },
  })
  return result || { __proto__: null, state: 'waiting' }
}

export async function browserOtpInspectBound(
  session: BrowserBridgeSession,
  options: { expectedRealm?: string | undefined } = {},
): Promise<{
  state: string
  subject?: string | undefined
  realm?: string | undefined
}> {
  const { expectedRealm = 'https://github.com' } = options
  const tab = await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [browserOtpAllowedOrigins(session), expectedRealm],
    target: { tabId: tab.id! },
    func: (origins: readonly string[], requestedRealm: string) => {
      if (
        !origins.includes(location.origin) ||
        !origins.includes(requestedRealm)
      ) {
        return { __proto__: null, state: 'attended' }
      }
      const subjects = [
        ...[
          ...document.querySelectorAll<HTMLMetaElement>(
            'meta[name="octolytics-dimension-user_login"]',
          ),
        ].map(element => element.content),
        ...[...document.querySelectorAll<HTMLElement>('[data-login]')]
          .filter(element => Boolean(element.getClientRects().length))
          .map(element => element.dataset['login'] ?? ''),
        ...[
          ...document.querySelectorAll<HTMLInputElement>(
            'input[name="login"],input[name="user[login]"]',
          ),
        ].map(element => element.value),
        ...[
          ...document.querySelectorAll<HTMLInputElement>(
            'input[autocomplete="username"],input[type="email"],input[name="username"],input[name="email"]',
          ),
        ].map(element => element.value),
      ]
        .filter(Boolean)
        .toSorted()
      const uniqueSubjects = [...new Set(subjects)]
      if (uniqueSubjects.length !== 1) {
        return { __proto__: null, state: 'attended' }
      }
      const fields = [
        ...document.querySelectorAll<HTMLInputElement>(
          'input[autocomplete="one-time-code"],input[name="app_otp"],input[name="otp"]',
        ),
      ].filter(element => Boolean(element.getClientRects().length))
      if (
        fields.length !== 1 ||
        !fields[0]!.form ||
        fields[0]!.disabled ||
        fields[0]!.getAttribute('aria-disabled') === 'true'
      ) {
        return { __proto__: null, state: 'attended' }
      }
      return {
        __proto__: null,
        state: 'ready',
        subject: uniqueSubjects[0],
        realm: location.origin,
      }
    },
  })
  if (
    typeof result === 'object' &&
    result !== null &&
    !Array.isArray(result) &&
    (result as Record<string, unknown>)['state'] === 'ready' &&
    typeof (result as Record<string, unknown>)['subject'] === 'string'
  ) {
    return {
      state: 'ready',
      subject: (result as Record<string, unknown>)['subject'] as string,
      ...((result as Record<string, unknown>)['realm'] !== 'https://github.com'
        ? { realm: String((result as Record<string, unknown>)['realm']) }
        : {}),
    }
  }
  return { state: 'attended' }
}

export async function browserOtpSubmitBound(
  session: BrowserBridgeSession,
  subject: string,
  otp: string,
  options: { expectedRealm?: string | undefined } = {},
): Promise<{ state: string }> {
  const { expectedRealm = 'https://github.com' } = options
  const tab = await ownedTab(session)
  try {
    const {
      0: { result },
    } = await extensionChrome.scripting.executeScript({
      args: [expectedRealm, subject, otp, browserOtpAllowedOrigins(session)],
      target: { tabId: tab.id! },
      func: (
        realm: string,
        expectedSubject: string,
        code: string,
        origins: readonly string[],
      ) => {
        const requestIsBound = () =>
          origins.includes(realm) &&
          location.origin === realm &&
          /^\d{6}$/u.test(code) &&
          subjectMatches()
        const subjectMatches = () => {
          const subjects = [
            ...[
              ...document.querySelectorAll<HTMLMetaElement>(
                'meta[name="octolytics-dimension-user_login"]',
              ),
            ].map(element => element.content),
            ...[...document.querySelectorAll<HTMLElement>('[data-login]')]
              .filter(element => Boolean(element.getClientRects().length))
              .map(element => element.dataset['login'] ?? ''),
            ...[
              ...document.querySelectorAll<HTMLInputElement>(
                'input[name="login"],input[name="user[login]"]',
              ),
            ].map(element => element.value),
            ...[
              ...document.querySelectorAll<HTMLInputElement>(
                'input[autocomplete="username"],input[type="email"],input[name="username"],input[name="email"]',
              ),
            ].map(element => element.value),
          ].filter(Boolean)
          return new Set(subjects).size === 1 && subjects[0] === expectedSubject
        }
        const otpField = () => {
          const fields = [
            ...document.querySelectorAll<HTMLInputElement>(
              'input[autocomplete="one-time-code"],input[name="app_otp"],input[name="otp"]',
            ),
          ].filter(element => Boolean(element.getClientRects().length))
          return fields.length === 1 ? fields[0] : undefined
        }
        if (!requestIsBound()) {
          return
        }
        const field = otpField()
        const form = field?.form
        const submit = form?.querySelector<HTMLButtonElement>(
          'button[type="submit"],input[type="submit"]',
        )
        if (!field || !form || !submit) {
          return
        }
        const submitTargetIsReady = () =>
          Boolean(
            !field.disabled &&
            field.getAttribute('aria-disabled') !== 'true' &&
            field.isConnected &&
            field.form === form &&
            field.getClientRects().length > 0 &&
            submit.isConnected &&
            submit.getClientRects().length > 0 &&
            !submit.disabled &&
            submit.getAttribute('aria-disabled') !== 'true',
          )
        if (!requestIsBound() || !submitTargetIsReady()) {
          return
        }
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set
        if (!setter) {
          return
        }
        setter.call(field, code)
        field.dispatchEvent(new Event('input', { bubbles: true }))
        field.dispatchEvent(new Event('change', { bubbles: true }))
        const filledTargetIsReady = () =>
          requestIsBound() &&
          submitTargetIsReady() &&
          field.value === code &&
          form.checkValidity()
        if (!filledTargetIsReady()) {
          field.value = ''
          return
        }
        form.requestSubmit(submit)
        return Object.setPrototypeOf({ state: 'submitted' }, null)
      },
    })
    return typeof result === 'object' &&
      result !== null &&
      !Array.isArray(result) &&
      (result as Record<string, unknown>)['state'] === 'submitted'
      ? Object.setPrototypeOf({ state: 'submitted' }, null)
      : Object.setPrototypeOf({ state: 'attended' }, null)
  } catch {
    return Object.setPrototypeOf({ state: 'attended' }, null)
  }
}

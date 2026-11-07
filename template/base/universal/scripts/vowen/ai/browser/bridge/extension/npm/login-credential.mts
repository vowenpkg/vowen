import type { BrowserBridgeSession } from '../types.mts'
import { extensionChrome } from '../chrome.mts'
import { ownedTab } from '../state.mts'

// The outer boundary rejects invalid session, account, and credential inputs.
// eslint-disable-next-line complexity -- credential boundary validation
export async function npmFillLoginCredential(
  session: BrowserBridgeSession,
  input: Record<string, unknown>,
): Promise<{ state: 'attended' | 'filled' | 'submitted' }> {
  if (
    session.authCommand !== 'npm:auth login' ||
    session.taskName !== 'npm-authentication' ||
    new URL(session.target).origin !== 'https://www.npmjs.com'
  ) {
    return { state: 'attended' }
  }
  const kind = input['kind']
  const source = input['source']
  const username = input['username']
  const value = input['value']
  if (
    (kind !== 'otp' && kind !== 'password') ||
    (source !== 'cli' && source !== 'extension') ||
    typeof username !== 'string' ||
    !username
  ) {
    return { state: 'attended' }
  }
  if (
    source === 'cli' &&
    (typeof value !== 'string' ||
      (kind === 'otp'
        ? !/^\d{6}$/u.test(value)
        : !value || value.length > 4096))
  ) {
    return { state: 'attended' }
  }
  const cliValue = source === 'cli' ? (value as string) : undefined
  const tab = await ownedTab(session)
  try {
    const scripts = await extensionChrome.scripting.executeScript({
      args: [kind, source, username, cliValue],
      target: { tabId: tab.id! },
      // This injected callback carries DOM checks into the isolated page context.
      // eslint-disable-next-line complexity -- serialized DOM safety checks
      func: async (
        credentialKind: 'otp' | 'password',
        credentialSource: 'cli' | 'extension',
        expectedUsername: string,
        suppliedValue?: string | undefined,
      ) => {
        if (location.origin !== 'https://www.npmjs.com') {
          return { __proto__: null, state: 'attended' }
        }
        const visible = (element: Element) =>
          element.getClientRects().length > 0
        const otpSelector =
          'input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="verification" i],input[aria-label*="one-time" i]'
        const selector =
          credentialKind === 'otp' ? otpSelector : 'input[type="password"]'
        const fields = [
          ...document.querySelectorAll<HTMLInputElement>(selector),
        ].filter(visible)
        if (fields.length !== 1 || !fields[0]!.form) {
          return { __proto__: null, state: 'attended' }
        }
        const field = fields[0]!
        const form = field.form!
        const usernameFields = [
          ...form.querySelectorAll<HTMLInputElement>(
            'input[autocomplete="username"],input[type="email"],input[name="username"],input[name="email"],input[name="login"]',
          ),
        ].filter(visible)
        const usernameMatches = () =>
          usernameFields.length === 1 &&
          usernameFields[0]!.value.trim() === expectedUsername
        if (
          usernameFields.some(
            candidateInput =>
              candidateInput.value &&
              candidateInput.value.trim() !== expectedUsername,
          ) ||
          (credentialKind === 'password' && !usernameMatches())
        ) {
          return { __proto__: null, state: 'attended' }
        }
        const submitControls = () => {
          const controls = [
            ...form.querySelectorAll<HTMLElement>(
              'button:not([type]),button[type="submit"],input[type="submit"]',
            ),
          ].filter(visible)
          return controls.filter(control => {
            const text =
              `${control.textContent || ''} ${'value' in control ? control.value : ''}`
                .trim()
                .replace(/\s+/gu, ' ')
            return credentialKind === 'otp'
              ? /^(?:confirm|continue|submit|verify)$/iu.test(text)
              : // Match complete, visible npm form actions only.
                /^(?:continue|log ?in|sign ?in)$/iu.test(text)
          })
        }
        const setFieldValue = (nextValue: string) => {
          const setter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
          )?.set
          if (!setter) {
            return false
          }
          setter.call(field, nextValue)
          field.dispatchEvent(new Event('input', { bubbles: true }))
          field.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        }
        if (credentialKind === 'otp' && !setFieldValue('')) {
          return { __proto__: null, state: 'attended' }
        }
        if (credentialSource === 'extension') {
          field.focus()
          field.click()
          await new Promise(resolve => setTimeout(resolve, 350))
          const hosts = [
            ...document.querySelectorAll<HTMLElement>(
              'com-1password-inline-menu,com-1password-button,[data-1password]',
            ),
          ].filter(visible)
          const normalizedUsername = expectedUsername.toLocaleLowerCase()
          const suggestions = hosts.flatMap(host =>
            host.shadowRoot
              ? [
                  ...host.shadowRoot.querySelectorAll<HTMLElement>(
                    'button,[role="option"]',
                  ),
                ].filter(candidate => {
                  if (!visible(candidate)) {
                    return false
                  }
                  const label =
                    `${candidate.getAttribute('aria-label') || ''} ${candidate.textContent || ''}`
                      .replace(/\s+/gu, ' ')
                      .trim()
                      .toLocaleLowerCase()
                  return label.includes(normalizedUsername)
                })
              : [],
          )
          if (suggestions.length !== 1) {
            return { __proto__: null, state: 'attended' }
          }
          suggestions[0]!.click()
          await new Promise(resolve => setTimeout(resolve, 350))
        } else {
          if (
            typeof suppliedValue !== 'string' ||
            !setFieldValue(suppliedValue)
          ) {
            return { __proto__: null, state: 'attended' }
          }
        }
        const currentFields = [
          ...document.querySelectorAll<HTMLInputElement>(selector),
        ].filter(visible)
        const validValue =
          credentialKind === 'otp'
            ? /^\d{6}$/u.test(field.value)
            : field.value.length > 0
        const controls = submitControls()
        if (
          currentFields.length !== 1 ||
          currentFields[0] !== field ||
          !field.isConnected ||
          field.form !== form ||
          field.disabled ||
          field.getAttribute('aria-disabled') === 'true' ||
          !validValue ||
          (credentialKind === 'password' && !usernameMatches()) ||
          controls.length !== 1 ||
          ('disabled' in controls[0]! && controls[0]!.disabled) ||
          controls[0]!.getAttribute('aria-disabled') === 'true' ||
          !form.checkValidity()
        ) {
          return { __proto__: null, state: 'attended' }
        }
        if (credentialKind === 'otp') {
          return { __proto__: null, state: 'filled' }
        }
        form.requestSubmit(controls[0])
        return { __proto__: null, state: 'submitted' }
      },
    })
    return scripts[0]?.result?.['state'] === 'submitted'
      ? { state: 'submitted' }
      : { state: 'attended' }
  } catch {
    return { state: 'attended' }
  }
}

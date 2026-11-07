import type {
  BrowserBridgeActionResult,
  BrowserBridgeInput,
  BrowserBridgeSession,
} from '../types.mts'
import { extensionChrome } from '../chrome.mts'
import { ownedTab } from '../state.mts'
import { inspectNpmOtpGuidance, stopNpmOtpGuidance } from './otp-guidance.mts'
import { sampleNpmIdentityMenu } from './identity.mts'

async function prepareNpmAuthentication(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  if (session.state === 'active') {
    const { 0: preparation } = await extensionChrome.scripting.executeScript({
      args: [{ prepare: true, expectedAccount: input.account ?? '' }],
      func: sampleNpmIdentityMenu,
      target: { tabId: session.tabId },
      world: 'ISOLATED',
    })
    if (preparation?.result && preparation.result.state !== 'unavailable') {
      return preparation.result
    }
  }
  return undefined
}

export async function npmAdvanceAuth(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const preparation = await prepareNpmAuthentication(session, input)
  if (preparation) {
    return preparation
  }
  let result: BrowserBridgeActionResult = { __proto__: null, state: 'waiting' }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (session.state !== 'active') {
      return result
    }
    const response = await extensionChrome.scripting.executeScript({
      args: [input.account, input.org],
      target: { tabId: session.tabId },
      // eslint-disable-next-line complexity -- bounded DOM state machine
      func: (account, org) => {
        const visible = (element: Element) =>
          element.getClientRects().length > 0
        const label = (element: Element) =>
          `${element.getAttribute('aria-label') || ''} ${element.textContent || ''} ${'value' in element ? String(element.value || '') : ''}`
            .trim()
            .replace(/\s+/gu, ' ')
        const selectExact = (expected: string) => {
          if (!expected) {
            return 'absent'
          }
          const matches = [
            ...document.querySelectorAll<HTMLElement>(
              'button,[role="button"],[role="option"],a,label',
            ),
          ].filter(element => {
            if (!visible(element)) {
              return false
            }
            const text = label(element).trim()
            const lowered = text.toLocaleLowerCase()
            const expectedLowered = expected.toLocaleLowerCase()
            return (
              text === expected ||
              lowered === `continue as ${expectedLowered}` ||
              lowered === `sign in as ${expectedLowered}` ||
              lowered === `signin as ${expectedLowered}`
            )
          })
          if (matches.length > 1) {
            return 'ambiguous'
          }
          if (matches.length === 1) {
            matches[0]!.click()
            return 'selected'
          }
          return 'absent'
        }
        const cooldownCandidate = [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[type="checkbox"][id="cooldownOptin_didOptForCooldown"], input[type="checkbox"][name="didOptForCooldown"]',
          ),
        ][0]
        const cooldown =
          cooldownCandidate &&
          typeof cooldownCandidate.click === 'function' &&
          typeof cooldownCandidate.checked === 'boolean'
            ? cooldownCandidate
            : undefined
        if (cooldown && !cooldown.checked) {
          cooldown.click()
        }
        const cooldownSelected = Boolean(cooldown?.checked)
        const accountState = selectExact(account)
        const orgState = selectExact(org)
        if (accountState === 'ambiguous' || orgState === 'ambiguous') {
          return {
            __proto__: null,
            challenge: 'ambiguity',
            cooldownSelected,
            state: 'waiting',
          }
        }
        const headings = [
          ...document.querySelectorAll<HTMLElement>('h1,h2,h3,[role="alert"]'),
        ]
          .filter(visible)
          .map(element => label(element))
          .join(' ')
        if (
          /permission|scope|access/i.test(headings) &&
          /new|change|request/i.test(headings)
        ) {
          return {
            __proto__: null,
            challenge: 'permission-delta',
            cooldownSelected,
            state: 'waiting',
          }
        }
        const accountChoices = document.querySelectorAll(
          '[role="listbox"],[role="option"],[aria-label*="account" i],[aria-label*="organization" i]',
        )
        if (
          (account && accountState === 'absent' && accountChoices.length > 0) ||
          (org && orgState === 'absent' && accountChoices.length > 0)
        ) {
          return {
            __proto__: null,
            challenge: 'ambiguity',
            cooldownSelected,
            state: 'waiting',
          }
        }
        const otp = [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]',
          ),
        ].filter(visible)[0]
        if (otp) {
          return {
            __proto__: null,
            challenge: 'otp',
            cooldownSelected,
            otpFocused: document.activeElement === otp,
            state: 'waiting',
          }
        }
        const challengeText = [
          ...document.querySelectorAll<HTMLElement>('h1,h2,h3,[role="alert"]'),
        ]
          .filter(visible)
          .map(element => label(element))
          .join(' ')
        if (
          /captcha|verify you are human|passkey|touch id|sso/i.test(
            challengeText,
          )
        ) {
          const challenge = /captcha|verify you are human/i.test(challengeText)
            ? 'captcha'
            : /passkey/i.test(challengeText)
              ? 'passkey'
              : /touch id/i.test(challengeText)
                ? 'touch-id'
                : 'sso'
          return {
            __proto__: null,
            challenge,
            cooldownSelected,
            state: 'waiting',
          }
        }
        const controls = [
          ...document.querySelectorAll<HTMLElement>(
            'button,input[type="submit"],a',
          ),
        ].filter(visible)
        // These are the provider's exact forward controls. Do not broaden this
        // set: unrelated buttons remain attended through the Navigator panel.
        const forward = controls.filter(element =>
          // npm's exact consent labels are intentionally narrow.
          /^(?:allow|approve|authorize|consent|continue|sign ?in)$/iu.test(
            label(element),
          ),
        )
        if (forward.length > 1) {
          return {
            __proto__: null,
            challenge: 'ambiguity',
            cooldownSelected,
            state: 'waiting',
          }
        }
        if (forward.length === 1) {
          forward[0]!.click()
          return {
            __proto__: null,
            accountSelected: accountState === 'selected',
            advanced: true,
            cooldownSelected,
            organizationSelected: orgState === 'selected',
            state: 'advanced',
          }
        }
        return {
          __proto__: null,
          accountSelected: accountState === 'selected',
          cooldownSelected,
          organizationSelected: orgState === 'selected',
          state: 'waiting',
        }
      },
    })
    result = (response[0]?.result as BrowserBridgeActionResult | undefined) ?? {
      __proto__: null,
      state: 'waiting',
    }
    if (result['challenge'] || result['advanced']) {
      break
    }
    if (attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)))
    }
  }
  const guidanceId = `npm-auth:${session.sessionId}`
  if (result['challenge'] === 'otp' && session.state === 'active') {
    await extensionChrome.scripting.executeScript({
      args: [session.target, Date.now() + 600_000, { guidanceId }],
      target: { tabId: session.tabId },
      world: 'ISOLATED',
      func: inspectNpmOtpGuidance,
    })
  }
  if (result['challenge'] !== 'otp' || session.state !== 'active') {
    await extensionChrome.scripting.executeScript({
      args: [guidanceId],
      target: { tabId: session.tabId },
      world: 'ISOLATED',
      func: stopNpmOtpGuidance,
    })
  }
  return result
}

import type { BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'
import { ownedTab } from './state.mts'

export async function socketOauthAuthorize(
  session: BrowserBridgeSession,
  expectedOrigin: string,
) {
  const tab = await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [expectedOrigin],
    target: { tabId: tab.id! },
    func: (origin: string) => {
      if (location.origin !== origin) {
        return { __proto__: null, challenge: 'ambiguity', state: 'human' }
      }
      const body = document.body?.innerText ?? ''
      if (
        document.querySelector(
          'input[autocomplete="one-time-code"],input[name*="otp" i],input[id*="otp" i]',
        )
      ) {
        return { __proto__: null, challenge: 'otp', state: 'human' }
      }
      const challengePatterns: ReadonlyArray<readonly [RegExp, string]> = [
        [/captcha|verify you are human|robot/iu, 'captcha'],
        [/passkey|security key/iu, 'passkey'],
        [/touch id|biometric/iu, 'touch-id'],
        [/single sign-on|\bsso\b/iu, 'sso'],
      ]
      for (const [pattern, challenge] of challengePatterns) {
        if (pattern.test(body)) {
          return { __proto__: null, challenge, state: 'human' }
        }
      }
      const controls = [
        ...document.querySelectorAll<HTMLElement>(
          'button,a,input[type="submit"]',
        ),
      ].filter(element => Boolean(element.getClientRects().length))
      const expected = controls.find(element =>
        /^(?:allow|authorize) socket$/iu.test(
          `${element.textContent ?? ''}`.replace(/\s+/gu, ' ').trim(),
        ),
      )
      if (!expected) {
        return { __proto__: null, challenge: 'ambiguity', state: 'human' }
      }
      if (
        ('disabled' in expected && expected.disabled) ||
        expected.getAttribute('aria-disabled') === 'true'
      ) {
        return { __proto__: null, state: 'waiting-enabled' }
      }
      expected.scrollIntoView({ block: 'center' })
      expected.click()
      return { __proto__: null, state: 'authorized' }
    },
  })
  return result || { __proto__: null, challenge: 'ambiguity', state: 'human' }
}

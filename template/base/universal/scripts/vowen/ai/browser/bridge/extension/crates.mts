import type { BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'
import { ownedTab } from './state.mts'

export async function cratesOauthAuthorize(session: BrowserBridgeSession) {
  const tab = await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: tab.id! },
    func: () => {
      if (
        !['https://crates.io', 'https://github.com'].includes(location.origin)
      ) {
        return { __proto__: null, challenge: 'ambiguity', state: 'human' }
      }
      const body = document.body?.innerText ?? ''
      const challengePatterns: ReadonlyArray<readonly [RegExp, string]> = [
        [/captcha|verify you are human|robot/iu, 'captcha'],
        [/passkey|security key/iu, 'passkey'],
        [/touch id|biometric/iu, 'touch-id'],
        [/single sign-on|\bsso\b/iu, 'sso'],
        // Accept one-time or one time wording and the provider's code prompts.
        [/one[- ]time|verification code|authenticator/iu, 'otp'],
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
        /^(?:allow|authorize) crates\.io$/iu.test(
          `${element.textContent ?? ''}`.replace(/\s+/gu, ' ').trim(),
        ),
      )
      if (expected) {
        expected.scrollIntoView({ block: 'center' })
        expected.click()
        return { __proto__: null, state: 'advancing' }
      }
      return {
        __proto__: null,
        // Recognizes only the token-creation page prompts.
        challenge: /create.*token|api token|new token/iu.test(body)
          ? 'token'
          : 'ambiguity',
        state: 'human',
      }
    },
  })
  return result || { __proto__: null, challenge: 'ambiguity', state: 'human' }
}

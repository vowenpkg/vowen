import type { BrowserBridgeSession } from './types.mts'
import type { BrowserBridgeInput } from './types.mts'
import { extensionChrome } from './chrome.mts'
import { ownedTab } from './state.mts'

export async function depotAuthObserve(session: BrowserBridgeSession) {
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => {
      const url = new URL(location.href)
      if (
        !['https://depot.dev', 'https://signin.depot.dev'].includes(url.origin)
      ) {
        return { __proto__: null, status: 'unexpected-origin' }
      }
      const organizationId = /^\/orgs\/(?<organization>[A-Za-z0-9_-]+)\//.exec(
        url.pathname,
      )?.groups?.['organization']
      const controls = [...document.querySelectorAll('a,button')]
      const authenticated =
        url.origin === 'https://depot.dev' &&
        organizationId &&
        ['Collapse sidebar', 'Projects', 'Settings'].every(label =>
          controls.some(element => element.textContent?.trim() === label),
        )
      const safeUrl = `${url.origin}${url.pathname}`
      return authenticated
        ? {
            __proto__: null,
            organizationId,
            status: 'authenticated',
            url: safeUrl,
          }
        : { __proto__: null, status: 'pending', url: safeUrl }
    },
  })
  return result
}

export async function depotAuthAdvance(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const tab = await ownedTab(session)
  const organization = input.organization ?? ''
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [organization],
    target: { tabId: tab.id! },
    func: (expectedOrganization: string) => {
      const url = new URL(location.href)
      if (
        !['https://depot.dev', 'https://signin.depot.dev'].includes(url.origin)
      ) {
        return { __proto__: null, state: 'human', challenge: 'ambiguity' }
      }
      const body = document.body?.innerText ?? ''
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
      const normalize = (value: string) =>
        value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase()
      const expected = normalize(expectedOrganization)
      const controls = [
        ...document.querySelectorAll<HTMLElement>(
          'button,a,input[type="submit"]',
        ),
      ].filter(element => Boolean(element.getClientRects().length))
      const organizationControl = controls.find(element => {
        const bound = ['data-organization', 'data-org', 'data-org-name']
          .map(attribute => element.getAttribute(attribute))
          .find(value => value !== null)
        return Boolean(
          expected &&
          ((bound !== undefined && normalize(bound) === expected) ||
            normalize(element.textContent ?? '') === expected),
        )
      })
      const knownControl = controls.find(element =>
        /^(?:continue|log in|next|select organization|sign in)$/iu.test(
          normalize(element.textContent ?? ''),
        ),
      )
      const chosen = organizationControl ?? knownControl
      if (!chosen) {
        if (/sign in|log in|authenticate/iu.test(body)) {
          return { __proto__: null, challenge: 'login', state: 'human' }
        }
        return { __proto__: null, state: 'waiting' }
      }
      if (
        ('disabled' in chosen && chosen.disabled) ||
        chosen.getAttribute('aria-disabled') === 'true'
      ) {
        return { __proto__: null, state: 'waiting-enabled' }
      }
      chosen.scrollIntoView({ block: 'center' })
      chosen.click()
      return {
        __proto__: null,
        state: 'advanced',
        transition: organizationControl ? 'organization' : 'continue',
      }
    },
  })
  return result || { __proto__: null, state: 'waiting' }
}

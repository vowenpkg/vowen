import type { BrowserBridgeInput, BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'
import { ownedTab } from './state.mts'
import {
  MCP_BROWSER_AUTH_ORIGINS,
  mcpBrowserAuthOriginAllowed,
} from '../protocol.mts'
import {
  isSlackMcpOAuthCallbackUrl,
  SLACK_DEFAULT_WORKSPACE_SLUG,
} from '../policy.mts'

export async function mcpOauthAuthorize(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const provider = input.provider ?? ''
  const expectedOrigin = input.expectedOrigin ?? ''
  if (!mcpBrowserAuthOriginAllowed(provider, expectedOrigin)) {
    return { __proto__: null, state: 'origin-mismatch' }
  }
  const allowMcpOAuthCallback =
    provider === 'slack' && expectedOrigin === 'https://slack.com'
  const tab = await ownedTab(session, { allowMcpOAuthCallback })
  if (
    allowMcpOAuthCallback &&
    tab.url !== undefined &&
    isSlackMcpOAuthCallbackUrl(tab.url)
  ) {
    return { __proto__: null, provider, state: 'authorized' }
  }
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [
      provider,
      MCP_BROWSER_AUTH_ORIGINS[provider]!,
      SLACK_DEFAULT_WORKSPACE_SLUG,
    ],
    target: { tabId: tab.id! },
    func: (
      selectedProvider: string,
      allowedOrigins: readonly string[],
      slackWorkspaceSlug: string,
    ) => {
      if (!allowedOrigins.includes(location.origin)) {
        return { __proto__: null, state: 'origin-mismatch' }
      }
      const visible = (element: Element) =>
        Boolean(element.getClientRects().length)
      const label = (element: Element) =>
        `${element.textContent || ''} ${'value' in element ? element.value : ''}`
          .trim()
          .replace(/\s+/gu, ' ')
      const surfaceText = (element: Element) => {
        const directText = [...element.childNodes]
          .filter(node => node.nodeType === 3)
          .map(node => node.textContent || '')
          .join(' ')
        return [
          directText,
          element.getAttribute('aria-label') || '',
          element.getAttribute('title') || '',
          element.getAttribute('placeholder') || '',
          'value' in element ? String(element.value) : '',
        ]
          .join(' ')
          .trim()
          .replace(/\s+/gu, ' ')
      }
      const surfaces = [
        ...document.querySelectorAll<HTMLElement>('body *'),
      ].filter(visible)
      const text = surfaces.map(surfaceText).join(' ')
      if (
        // Match binding acceptance language near terms, excluding standalone footer links.
        /\b(?:by (?:clicking|continuing|proceeding)\b.{0,120}\b(?:accept|agree)|i (?:accept|agree))\b.{0,100}\b(?:agreement|terms)\b/iu.test(
          text,
        )
      ) {
        return { __proto__: null, challenge: 'legal-terms', state: 'human' }
      }
      if (/additional permissions|new scopes/iu.test(text)) {
        return {
          __proto__: null,
          challenge: 'permission-delta',
          state: 'human',
        }
      }
      const captchaVisible = surfaces.some(element => {
        const challengeText = surfaceText(element)
        // Match active verification instructions, not passive protection notices.
        if (
          /verify (?:that )?you are human|i(?:'|’)m not a robot|i am not a robot|(?:complete|enter|solve).{0,40}\bcaptcha\b/iu.test(
            challengeText,
          )
        ) {
          return true
        }
        return (
          element.tagName === 'IFRAME' &&
          /(?:captcha|challenge)/iu.test(element.getAttribute('title') || '') &&
          (/\/bframe\b|hcaptcha\.com|challenges\.cloudflare\.com/iu.test(
            element.getAttribute('src') || '',
          ) ||
            (/\/recaptcha\/(?:api2|enterprise)\/anchor\b/iu.test(
              element.getAttribute('src') || '',
            ) &&
              element.getBoundingClientRect().height >= 70))
        )
      })
      if (captchaVisible) {
        return { __proto__: null, challenge: 'captcha', state: 'human' }
      }
      // Provider login challenges must pause for an attended human step.
      const challengePatterns: ReadonlyArray<readonly [RegExp, string]> = [
        [/passkey|security key/iu, 'passkey'],
        [/touch id|biometric/iu, 'touch-id'],
        [/single sign-on|\bsso\b/iu, 'sso'],
        [/one[- ]time|verification code|authenticator/iu, 'otp'],
      ]
      for (const [pattern, challenge] of challengePatterns) {
        if (pattern.test(text)) {
          return { __proto__: null, challenge, state: 'human' }
        }
      }
      const consentOptions = [
        ...document.querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"]',
        ),
      ].filter(visible)
      const uncheckedOptions = consentOptions.filter(
        option =>
          option.checked !== true &&
          option.getAttribute('aria-checked') !== 'true',
      )
      function recognizedNotionTrustOption() {
        if (
          selectedProvider !== 'notion' ||
          location.origin !== 'https://app.notion.com'
        ) {
          return undefined
        }
        const recognized = consentOptions.filter(option => {
          const labels = [
            ...((option as HTMLInputElement).labels || []),
            option.closest?.('label'),
          ]
          const optionLabels = [
            option.getAttribute('aria-label') || '',
            option.getAttribute('title') || '',
            ...labels.map(
              associatedLabel => associatedLabel?.textContent || '',
            ),
          ].map(optionLabel => optionLabel.trim().replace(/\s+/gu, ' '))
          return optionLabels.some(optionLabel =>
            /^i recognize and trust (?:this )?url[.!]?$/iu.test(optionLabel),
          )
        })
        return recognized.length === 1 ? recognized[0] : undefined
      }
      const clickedKey = Symbol.for('socket.mcp.oauth.clicked')
      const clicked = (Reflect.get(globalThis, clickedKey) ??
        new WeakMap()) as WeakMap<Element, string>
      Reflect.set(globalThis, clickedKey, clicked)
      function selectTrustedUrl() {
        const trustOption = recognizedNotionTrustOption()
        if (!trustOption) {
          return undefined
        }
        const trusted =
          trustOption.checked === true ||
          trustOption.getAttribute('aria-checked') === 'true'
        if (trusted) {
          return undefined
        }
        if (uncheckedOptions.length !== 1) {
          return undefined
        }
        if (
          trustOption.disabled ||
          trustOption.getAttribute('aria-disabled') === 'true' ||
          clicked.get(trustOption) === 'trust'
        ) {
          return {
            __proto__: null,
            provider: selectedProvider,
            state: 'waiting',
          }
        }
        clicked.set(trustOption, 'trust')
        trustOption.click()
        return {
          __proto__: null,
          provider: selectedProvider,
          state: 'advancing',
        }
      }
      const trustResult = selectTrustedUrl()
      if (trustResult) {
        return trustResult
      }
      if (uncheckedOptions.length > 0) {
        return {
          __proto__: null,
          challenge: 'permission-delta',
          state: 'human',
        }
      }
      function selectSlackWorkspace() {
        if (
          selectedProvider !== 'slack' ||
          location.origin !== 'https://slack.com' ||
          location.pathname !== '/workspace-signin'
        ) {
          return undefined
        }
        const workspaceFields = [
          ...document.querySelectorAll<HTMLInputElement>(
            'input:not([type="password"])[placeholder*="slack.com" i]',
          ),
        ].filter(visible)
        const field = workspaceFields[0]!
        if (workspaceFields.length !== 1 || field.disabled || field.readOnly) {
          return {
            __proto__: null,
            challenge: 'workspace-selection',
            state: 'human',
          }
        }
        if (field.value !== slackWorkspaceSlug) {
          const setter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
          )?.set
          if (!setter) {
            return {
              __proto__: null,
              challenge: 'workspace-selection',
              state: 'human',
            }
          }
          setter.call(field, slackWorkspaceSlug)
          field.dispatchEvent(new Event('input', { bubbles: true }))
          field.dispatchEvent(new Event('change', { bubbles: true }))
        }
        const continueButtons = [
          ...document.querySelectorAll<HTMLButtonElement>('button'),
        ].filter(
          button => visible(button) && /^continue$/iu.test(label(button)),
        )
        const continueButton = continueButtons[0]
        if (continueButtons.length !== 1 || !continueButton) {
          return {
            __proto__: null,
            challenge: 'workspace-selection',
            state: 'human',
          }
        }
        if (
          continueButton.disabled ||
          continueButton.getAttribute('aria-disabled') === 'true' ||
          clicked.get(continueButton) === 'workspace-selection'
        ) {
          return {
            __proto__: null,
            provider: selectedProvider,
            state: 'waiting',
          }
        }
        clicked.set(continueButton, 'workspace-selection')
        continueButton.click()
        return {
          __proto__: null,
          provider: selectedProvider,
          state: 'advancing',
        }
      }
      function selectAuthorizationControl() {
        const controls = [
          ...document.querySelectorAll<HTMLElement>(
            'button,a,input[type="submit"],input[type="button"],[role="button"]',
          ),
        ].filter(
          control =>
            visible(control) &&
            !('disabled' in control && control.disabled) &&
            control.getAttribute('aria-disabled') !== 'true',
        )
        const expectedControls = controls.filter(control =>
          /^(?:allow|approve|authorize|connect|continue)$/iu.test(
            label(control),
          ),
        )
        if (expectedControls.length > 1) {
          return { __proto__: null, challenge: 'ambiguity', state: 'human' }
        }
        const expected = expectedControls[0]
        if (!expected) {
          return {
            __proto__: null,
            provider: selectedProvider,
            state: 'waiting',
          }
        }
        const actionLabel = label(expected).toLowerCase()
        if (clicked.get(expected) === actionLabel) {
          return {
            __proto__: null,
            provider: selectedProvider,
            state: 'waiting',
          }
        }
        clicked.set(expected, actionLabel)
        const advancing = actionLabel === 'continue'
        expected.scrollIntoView({ block: 'center' })
        expected.click()
        return {
          __proto__: null,
          provider: selectedProvider,
          state: advancing ? 'advancing' : 'authorized',
        }
      }
      return selectSlackWorkspace() ?? selectAuthorizationControl()
    },
  })
  return result || { __proto__: null, state: 'waiting' }
}

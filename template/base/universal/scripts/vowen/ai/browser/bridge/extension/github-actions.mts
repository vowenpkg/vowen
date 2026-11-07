import type { BrowserBridgeInput, BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'

import { githubDevicePageStep } from './github.mts'
import { browserOtpSubmit } from './otp.mts'
import { githubContinueAccountPage } from '../github/account.mts'
import { ownedTab } from './state.mts'

export async function githubAdvance(session: BrowserBridgeSession) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => {
      const visible = (element: Element) =>
        Boolean(element && element.getClientRects().length)
      const controls = [
        ...document.querySelectorAll<HTMLElement>(
          'button,a,input[type="submit"]',
        ),
      ]
      const control = controls.find(element => {
        const label =
          `${element.textContent || ''} ${'value' in element ? element.value : ''}`
            .trim()
            .toLowerCase()
        // Accept GitHub's rendered not-found title or its standalone 404 line.
        return (
          visible(element) &&
          (label === 'continue' ||
            label.includes('sign in with sigil') ||
            /^authorize github(?: cli)?$/u.test(label))
        )
      })
      if (!control) {
        return { __proto__: null, action: 'none' }
      }
      control.scrollIntoView({ block: 'center' })
      control.click()
      return { __proto__: null, action: 'clicked' }
    },
  })
  return {
    __proto__: null,
    action: result?.action === 'clicked' ? 'clicked' : 'none',
  }
}

export async function githubContinueAccount(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [input.expectedLogin || ''],
    target: { tabId: session.tabId },
    func: githubContinueAccountPage,
  })
  return result || { __proto__: null, state: 'not-applicable' }
}
export async function githubDeviceAuthorize(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [
      input.code,
      input.org,
      {
        application: input.application ?? 'github',
        expectedLogin: input.expectedLogin ?? '',
        resumeDevice: session.artifacts['githubSigilAppPending'] === 'true',
      },
    ],
    target: { tabId: session.tabId },
    func: githubDevicePageStep,
  })
  const transition =
    result && 'transition' in result ? result.transition : undefined
  if (transition === 'sigil-app') {
    session.artifacts['githubSigilAppPending'] = 'true'
  } else if (transition === 'resume-device') {
    delete session.artifacts['githubSigilAppPending']
  }
  if (
    result?.state === 'human' &&
    'challenge' in result &&
    result.challenge === 'otp'
  ) {
    return await browserOtpSubmit(session)
  }
  return result || { __proto__: null, state: 'human' }
}
export async function githubGhcrAction(
  session: BrowserBridgeSession,
  action: string,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const packageName = input.packageName
  const mode = input.mode
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [action, packageName, mode, session.target],
    target: { tabId: session.tabId },
    func: async (
      selectedAction,
      selectedPackage,
      selectedMode,
      expectedTarget,
    ) => {
      function matchesResource(): boolean {
        try {
          const expected = new URL(expectedTarget)
          const match =
            /^\/orgs\/[^/]+\/packages\/container\/([^/]+)\/settings\/?$/u.exec(
              location.pathname,
            )
          return (
            location.origin === 'https://github.com' &&
            expected.origin === location.origin &&
            expected.pathname === location.pathname &&
            Boolean(match && decodeURIComponent(match[1]!) === selectedPackage)
          )
        } catch {
          return false
        }
      }
      if (!matchesResource()) {
        return { __proto__: null, outcome: 'resource-mismatch' }
      }
      const visible = (element: Element) =>
        Boolean(element && element.getClientRects().length)
      const text = (element: HTMLElement) =>
        `${element.textContent || ''} ${'value' in element ? element.value : ''}`.trim()
      const find = (pattern: RegExp) =>
        [...document.querySelectorAll<HTMLElement>('button,input,a')].find(
          element => visible(element) && pattern.test(text(element)),
        )
      const waitFor = async (pattern: RegExp) => {
        const deadline = Date.now() + 10_000
        while (Date.now() < deadline) {
          const found = find(pattern)
          if (found) {
            return found
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        return undefined
      }
      const verifyMutation = () => {
        const body = document.body?.innerText || ''
        if (selectedAction === 'github.ghcr.flip-public') {
          return /currently public/i.test(body)
        }
        const packagePath = selectedPackage
          .split('/')
          .map(segment => encodeURIComponent(segment))
          .join('/')
        const packageIsAbsent =
          // GitHub uses either a prose error or a standalone status code.
          /page not found|(?:^|\n)404(?:\n|$)/i.test(body)
        return location.pathname.includes(packagePath) && packageIsAbsent
      }
      if (selectedMode === 'assist') {
        return { __proto__: null, outcome: 'needs-human' }
      }
      if (selectedMode === 'verify') {
        return {
          __proto__: null,
          outcome: verifyMutation() ? 'verified' : 'verification-timeout',
        }
      }
      const triggerPattern =
        selectedAction === 'github.ghcr.flip-public'
          ? /change visibility/i
          : /delete this package/i
      const trigger = await waitFor(triggerPattern)
      if (!trigger) {
        return { __proto__: null, outcome: 'control-missing' }
      }
      trigger.click()
      const selectPublic = async () => {
        if (selectedAction === 'github.ghcr.flip-public') {
          const publicControl = await waitFor(/^public$/i)
          publicControl?.click()
        }
      }
      await selectPublic()
      const inputs = [
        ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          'input[type="text"],textarea',
        ),
      ].filter(visible)
      const confirmation = inputs.at(-1)
      if (!confirmation) {
        return { __proto__: null, outcome: 'confirmation-missing' }
      }
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set
      setter?.call(confirmation, selectedPackage)
      confirmation.dispatchEvent(new Event('input', { bubbles: true }))
      const confirmPattern =
        selectedAction === 'github.ghcr.flip-public'
          ? /change package visibility/i
          : /^delete/i
      const confirm = await waitFor(confirmPattern)
      if (!confirm) {
        return { __proto__: null, outcome: 'confirmation-control-missing' }
      }
      confirm.click()
      const verifyDeadline = Date.now() + 15_000
      while (Date.now() < verifyDeadline) {
        if (verifyMutation()) {
          return { __proto__: null, outcome: 'verified' }
        }
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      return { __proto__: null, outcome: 'verification-timeout' }
    },
  })
  return { __proto__: null, outcome: result?.outcome || 'extension-failure' }
}

export async function githubGhcrActionsAccess(
  session: BrowserBridgeSession,
  action: string,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [action, input.packageName, input.repository, input.role ?? 'Write'],
    target: { tabId: session.tabId },
    func: async (
      selectedAction,
      selectedPackage,
      selectedRepository,
      selectedRole,
    ) => {
      const normalize = (value: string) =>
        value.replaceAll(/\s+/gu, ' ').trim().toLowerCase()
      const visible = (element: Element) =>
        Boolean(element && element.getClientRects().length)
      const label = (element: HTMLElement) =>
        normalize(
          `${element.textContent || ''} ${'value' in element ? element.value : ''}`,
        )
      const controls = () => [
        ...document.querySelectorAll<HTMLElement>(
          'button,a,input,select,[role="button"]',
        ),
      ]
      const desiredRole = selectedRole || 'Write'
      const bodyText = () => normalize(document.body?.innerText || '')
      const packagePath = `/container/${encodeURIComponent(selectedPackage)}/settings`
      const accessRow = () => {
        const repository = normalize(selectedRepository)
        const repositoryElement = [
          ...document.querySelectorAll<HTMLElement>('a,button,td,li,span'),
        ].find(element => visible(element) && label(element) === repository)
        return repositoryElement?.closest<HTMLElement>(
          'tr,li,[role="row"],div.Box-row',
        )
      }
      const hasAccess = () => {
        const row = accessRow()
        return Boolean(
          row &&
          [
            ...row.querySelectorAll<HTMLElement>(
              'button,select,[aria-selected="true"]',
            ),
          ].some(
            element =>
              visible(element) && label(element) === normalize(desiredRole),
          ),
        )
      }
      const waitFor = async (pattern: RegExp, last = false) => {
        const deadline = Date.now() + 10_000
        while (Date.now() < deadline) {
          const matches = controls().filter(
            element => visible(element) && pattern.test(label(element)),
          )
          const found = last ? matches.at(-1) : matches[0]
          if (found && !('disabled' in found && found.disabled)) {
            return found
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        return undefined
      }
      const waitForExact = async (expected: string) => {
        const deadline = Date.now() + 10_000
        const normalized = normalize(expected)
        while (Date.now() < deadline) {
          const found = controls().find(
            element => visible(element) && label(element) === normalized,
          )
          if (found && !('disabled' in found && found.disabled)) {
            return found
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        return undefined
      }
      const addRepository = async () => {
        const add = await waitFor(/add repository/i)
        if (!add) {
          return false
        }
        add.click()
        const repositoryInput = [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[type="search"],input[type="text"]',
          ),
        ].find(visible)
        if (!repositoryInput) {
          return false
        }
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set
        setter?.call(repositoryInput, selectedRepository)
        repositoryInput.dispatchEvent(new Event('input', { bubbles: true }))
        repositoryInput.dispatchEvent(new Event('change', { bubbles: true }))
        const repositoryChoice = await waitForExact(selectedRepository)
        if (!repositoryChoice) {
          return false
        }
        repositoryChoice.click()
        return true
      }
      if (
        location.pathname !== `/orgs/example-org/packages${packagePath}` ||
        !bodyText().includes('manage actions access')
      ) {
        return { __proto__: null, outcome: 'needs-human' }
      }
      const verified = hasAccess()
      if (verified || selectedAction === 'github.ghcr.actions-access.read') {
        return { __proto__: null, outcome: verified ? 'verified' : 'absent' }
      }
      const existingRow = accessRow()
      if (existingRow) {
        const roleControl = [
          ...existingRow.querySelectorAll<HTMLElement>(
            'button,select,[role="button"]',
          ),
        ].find(visible)
        if (!roleControl) {
          return { __proto__: null, outcome: 'needs-human' }
        }
        roleControl.click()
      } else {
        if (!(await addRepository())) {
          return { __proto__: null, outcome: 'unknown-effect' }
        }
      }
      const role = await waitFor(new RegExp(`^${desiredRole}$`, 'i'))
      if (!role) {
        return { __proto__: null, outcome: 'unknown-effect' }
      }
      role.click()
      const confirm = await waitFor(/^add repository$|^save$/i, true)
      if (!confirm) {
        return { __proto__: null, outcome: 'unknown-effect' }
      }
      confirm.click()
      const verifyDeadline = Date.now() + 15_000
      while (Date.now() < verifyDeadline) {
        if (hasAccess()) {
          return { __proto__: null, outcome: 'verified' }
        }
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      return { __proto__: null, outcome: 'unknown-effect' }
    },
  })
  return { __proto__: null, outcome: result?.outcome || 'extension-failure' }
}

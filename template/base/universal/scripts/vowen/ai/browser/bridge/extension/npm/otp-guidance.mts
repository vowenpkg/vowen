import { extensionChrome } from '../chrome.mts'
import { npmStagedApprovalConfirmed } from './staged-guidance.mts'
import type { BrowserBridgeSession } from '../types.mts'

export function npmOtpGuidanceAllowed(
  taskName: string,
  kind: 'guidance' | 'mutation',
  target: string,
): boolean {
  const url = new URL(target)
  return (
    kind === 'guidance' &&
    url.origin === 'https://www.npmjs.com' &&
    ((['npm-trusted-publisher', 'npm-trusted-publisher-migrate'].includes(
      taskName,
    ) &&
      /^\/package\/.+\/access\/?$/u.test(url.pathname)) ||
      (taskName === 'npm-staged-approve' &&
        /^\/settings\/[^/]+\/staged-packages\/?$/u.test(url.pathname)))
  )
}

export interface NpmOtpGuidanceOptions {
  guidanceId?: string | undefined
}

interface NpmOtpGuidanceRegistration {
  guidanceId: string
  dispose: () => void
  check: () => void
  submit: (event: Event) => void
}

interface NpmOtpGuidanceRegistry {
  fields: WeakMap<HTMLInputElement, NpmOtpGuidanceRegistration>
  cleanups: Map<string, Set<() => void>>
  delegate?: ((event: Event) => void) | undefined
}

export function inspectNpmOtpGuidance(
  target: string,
  deadline: number,
  options?: NpmOtpGuidanceOptions | undefined,
) {
  const opts = { __proto__: null, ...options } as NpmOtpGuidanceOptions
  const guidanceId = opts.guidanceId ?? 'npm-otp'
  const expected = new URL(target)
  function activeContext(): boolean {
    return location.origin === expected.origin && Date.now() < deadline
  }
  if (!activeContext()) {
    return { __proto__: null, state: 'waiting' }
  }
  const visible = (element: Element) => element.getClientRects().length > 0
  const inputSelector =
    'input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]'
  const inputs = [
    ...document.querySelectorAll<HTMLInputElement>(inputSelector),
  ].filter(visible)
  function onePasswordMenuReady(input: HTMLInputElement): boolean {
    return [
      input.value === '',
      document.activeElement === input,
      Boolean(document.querySelector('com-1password-menu')),
      /1Password menu is available\. Press down arrow to select\./iu.test(
        document.getElementById('1p-menu-live-region')?.textContent || '',
      ),
    ].every(Boolean)
  }
  if (inputs.length === 1 && inputs[0]!.form) {
    const input = inputs[0]!
    const registryKey = Symbol.for('socket.npm.otp-guidance')
    const existingRegistry = Reflect.get(globalThis, registryKey) as
      | NpmOtpGuidanceRegistry
      | undefined
    const registry: NpmOtpGuidanceRegistry = existingRegistry ?? {
      fields: new WeakMap(),
      cleanups: new Map(),
    }
    Reflect.set(globalThis, registryKey, registry)
    const previous = registry.fields.get(input)
    if (previous?.guidanceId !== guidanceId) {
      previous?.dispose()
      let pending = false
      const form = input.form
      let editRevision = 0
      let active = true
      let submissionTimer: ReturnType<typeof setTimeout> | undefined
      const registrations =
        registry.cleanups.get(guidanceId) ?? new Set<() => void>()
      registry.cleanups.set(guidanceId, registrations)
      let rejectedValue: string | undefined
      const registration = { guidanceId, dispose, check, submit }
      registry.fields.set(input, registration)
      registrations.add(dispose)
      let invalid = input.getAttribute('aria-invalid') === 'true'
      let alerts = [...document.querySelectorAll('[role="alert"]')].filter(
        visible,
      )
      const observer = new MutationObserver(() => {
        if (!input.isConnected) {
          dispose()
          return
        }
        const nextInvalid = input.getAttribute('aria-invalid') === 'true'
        const nextAlerts = [
          ...document.querySelectorAll('[role="alert"]'),
        ].filter(
          element =>
            visible(element) &&
            /invalid|incorrect|expired|try again|not valid/iu.test(
              element.textContent || '',
            ),
        )
        if (
          (nextInvalid && !invalid) ||
          nextAlerts.some(element => !alerts.includes(element))
        ) {
          pending = false
          rejectedValue = input.value
        }
        invalid = nextInvalid
        alerts = nextAlerts
        check()
      })
      function check() {
        if (
          !active ||
          !input.isConnected ||
          !currentInput() ||
          registry.fields.get(input) !== registration ||
          Date.now() >= deadline
        ) {
          return
        }
        if (pending && submissionTimer === undefined) {
          return
        }
        editRevision += 1
        if (submissionTimer !== undefined) {
          clearTimeout(submissionTimer)
          submissionTimer = undefined
          pending = false
        }
        if (
          pending ||
          input.value === rejectedValue ||
          input.value.length !== 6 ||
          !/^[0-9]{6}$/u.test(input.value)
        ) {
          return
        }
        pending = true
        const scheduledRevision = editRevision
        const scheduledValue = input.value
        submissionTimer = setTimeout(() => {
          submissionTimer = undefined
          if (
            !active ||
            !input.isConnected ||
            !currentInput() ||
            !pending ||
            editRevision !== scheduledRevision ||
            input.value !== scheduledValue ||
            registry.fields.get(input) !== registration ||
            Date.now() >= deadline ||
            input.value.length !== 6 ||
            !/^[0-9]{6}$/u.test(input.value)
          ) {
            pending = false
            return
          }
          form?.requestSubmit()
        }, 0)
      }
      function submit(event: Event) {
        if (event.target === input) {
          check()
        }
      }
      function currentInput() {
        const candidates = [
          ...document.querySelectorAll<HTMLInputElement>(inputSelector),
        ].filter(visible)
        return (
          candidates.length === 1 &&
          candidates[0] === input &&
          input.form === form
        )
      }
      observer.observe(document.body, {
        attributes: true,
        childList: true,
        subtree: true,
      })
      function ensureDelegate() {
        if (!registry.delegate) {
          registry.delegate = event => {
            if (event.target instanceof HTMLInputElement) {
              registry.fields.get(event.target)?.submit(event)
            }
          }
          document.addEventListener('input', registry.delegate)
          document.addEventListener('change', registry.delegate)
        }
      }
      ensureDelegate()
      const expiryTimer = setTimeout(
        dispose,
        Math.max(0, deadline - Date.now()),
      )
      globalThis.addEventListener('pagehide', dispose, { once: true })
      input.focus()
      function dispose() {
        if (!active) {
          return
        }
        active = false
        pending = false
        clearTimeout(submissionTimer)
        clearTimeout(expiryTimer)
        globalThis.removeEventListener?.('pagehide', dispose)
        observer.disconnect()
        if (registry.fields.get(input) === registration) {
          registry.fields.delete(input)
        }
        registrations.delete(dispose)
        if (registrations.size === 0) {
          registry.cleanups.delete(guidanceId)
        }
        if (registry.cleanups.size === 0 && registry.delegate) {
          document.removeEventListener('input', registry.delegate)
          document.removeEventListener('change', registry.delegate)
          registry.delegate = undefined
        }
      }
    } else {
      previous.check()
    }
    const onePasswordMenuAvailable = onePasswordMenuReady(input)
    return { __proto__: null, state: 'otp', onePasswordMenuAvailable }
  }
  function expectedPageIsVisible(): boolean {
    return inputs.length === 0 && location.pathname === expected.pathname
  }
  if (!expectedPageIsVisible()) {
    return { __proto__: null, state: 'waiting' }
  }
  if (expected.pathname.endsWith('/staged-packages')) {
    return { __proto__: null, state: 'waiting' }
  }
  const settings = [
    ...document.querySelectorAll('[id$="-repoInfo"],[name="repositoryOwner"]'),
  ].some(visible)
  const addPublisher = [...document.querySelectorAll('button,a')].some(
    element =>
      visible(element) &&
      [
        'add trusted publisher',
        'add a trusted publisher',
        'add trusted publisher connection',
      ].includes((element.textContent || '').trim().toLowerCase()),
  )
  return {
    __proto__: null,
    state: settings || addPublisher ? 'ready' : 'waiting',
  }
}

export function stopNpmOtpGuidance(guidanceId: string): void {
  const registry = Reflect.get(
    globalThis,
    Symbol.for('socket.npm.otp-guidance'),
  ) as NpmOtpGuidanceRegistry | undefined
  for (const dispose of registry?.cleanups.get(guidanceId) ?? []) {
    dispose()
  }
}

export async function selectNpmOnePasswordSuggestion(
  tabId: number,
  options?: { browser?: typeof extensionChrome | undefined } | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options }
  const browser = opts.browser ?? extensionChrome
  const debuggee = { tabId }
  const debuggerCommand = browser.debugger.sendCommand as unknown as (
    target: { tabId: number },
    method: 'Input.dispatchKeyEvent',
    parameters: Record<string, string | number>,
  ) => Promise<unknown>
  async function pressKey(key: string, code: string, keyCode: number) {
    const parameters = {
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    }
    await debuggerCommand(debuggee, 'Input.dispatchKeyEvent', {
      ...parameters,
      type: 'keyDown',
    })
    await debuggerCommand(debuggee, 'Input.dispatchKeyEvent', {
      ...parameters,
      type: 'keyUp',
    })
  }
  await browser.debugger.attach(debuggee, '1.3')
  try {
    await pressKey('ArrowDown', 'ArrowDown', 40)
    await new Promise(resolve => setTimeout(resolve, 100))
    const { 0: selected } = await browser.scripting.executeScript({
      target: debuggee,
      world: 'ISOLATED',
      func: () => {
        const input = document.querySelector<HTMLInputElement>('#login_otp')
        const announcement =
          document.getElementById('1p-menu-live-region')?.textContent || ''
        return (
          input?.value === '' &&
          document.activeElement === input &&
          /\bselected\b/iu.test(announcement) &&
          /1Password/iu.test(announcement)
        )
      },
    })
    if (!selected?.result) {
      return false
    }
    await pressKey('Enter', 'Enter', 13)
    return true
  } finally {
    await browser.debugger.detach(debuggee).catch(() => undefined)
  }
}

export function watchNpmOtpGuidance(config: {
  confirmation: boolean
  deadline: number
  guidanceId: string
  pending: () => boolean
  resolve: () => Promise<unknown>
  session: Pick<
    BrowserBridgeSession,
    'taskName' | 'target' | 'tabId' | 'windowId' | 'stagedApproval'
  >
}): () => void {
  if (
    !npmOtpGuidanceAllowed(
      config.session.taskName,
      config.confirmation ? 'mutation' : 'guidance',
      config.session.target,
    )
  ) {
    return () => {}
  }
  let stopped = false
  let onePasswordAttempted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function isPending(): boolean {
    return !stopped && config.pending() && Date.now() < config.deadline
  }
  async function cleanup(): Promise<void> {
    await extensionChrome.scripting
      .executeScript({
        args: [config.guidanceId],
        target: { tabId: config.session.tabId },
        world: 'ISOLATED',
        func: stopNpmOtpGuidance,
      })
      .catch(() => {})
  }
  async function guidanceReady(state: string | undefined): Promise<boolean> {
    if (!isPending()) {
      return false
    }
    if (state === 'ready') {
      return true
    }
    return (
      state === 'waiting' &&
      (await npmStagedApprovalConfirmed(config.session)) &&
      isPending()
    )
  }
  async function poll(): Promise<void> {
    if (!isPending()) {
      await cleanup()
      return
    }
    try {
      const { 0: observation } = await extensionChrome.scripting.executeScript({
        args: [
          config.session.target,
          config.deadline,
          { guidanceId: config.guidanceId },
        ],
        target: { tabId: config.session.tabId },
        world: 'ISOLATED',
        func: inspectNpmOtpGuidance,
      })
      if (await guidanceReady(observation?.result?.state)) {
        stopped = true
        await config.resolve()
        return
      }
      if (
        isPending() &&
        !onePasswordAttempted &&
        observation?.result?.state === 'otp' &&
        observation.result.onePasswordMenuAvailable
      ) {
        onePasswordAttempted = true
        await selectNpmOnePasswordSuggestion(config.session.tabId)
      }
    } catch {
    } finally {
      if (!isPending()) {
        await cleanup()
      }
    }
    if (isPending()) {
      timer = setTimeout(() => {
        void poll()
      }, 1000)
    }
  }
  void poll()
  return () => {
    stopped = true
    clearTimeout(timer)
    void cleanup()
  }
}

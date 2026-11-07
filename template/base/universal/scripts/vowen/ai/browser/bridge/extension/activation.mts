import { extensionChrome } from './chrome.mts'

const activationKey = 'keelBrowserBridgeEnabled'
let initialized = false
let enabled = false
let failure: string | undefined
let initialization: Promise<boolean> | undefined
let clickQueue = Promise.resolve()
const listeners = new Set<(enabled: boolean) => void>()

export function browserActivationIsInitialized(): boolean {
  return initialized
}

export function browserActivationEnabled(): boolean {
  return initialized && enabled
}

export function browserActivationFailure(): string | undefined {
  return failure
}

export function browserActivationStartupPreference(): Promise<boolean> {
  return initializeBrowserActivation()
}

export function onBrowserActivationChange(
  listener: (enabled: boolean) => void,
): void {
  listeners.add(listener)
}

export function initializeBrowserActivation(): Promise<boolean> {
  initialization ??= Promise.resolve()
    .then(() => extensionChrome.storage.local.get(activationKey))
    .then(values => {
      const stored = values[activationKey]
      if (stored === undefined) {
        enabled = true
      } else if (typeof stored === 'boolean') {
        enabled = stored
      } else {
        enabled = false
        failure = 'ACTIVATION_PREFERENCE_INVALID'
      }
      initialized = true
      return enabled
    })
    .catch(error => {
      enabled = false
      failure =
        error instanceof Error ? error.message : 'ACTIVATION_READ_FAILED'
      initialized = true
      return false
    })
  return initialization
}

async function publishActivation(): Promise<void> {
  const action = extensionChrome.action
  if (!action) {
    return
  }
  await action.setIcon({
    path: {
      16: enabled ? 'icons/shield-16.png' : 'icons/shield-off-16.png',
      32: enabled ? 'icons/shield-32.png' : 'icons/shield-off-32.png',
    },
  })
  await action.setTitle({
    title: enabled
      ? 'Keel Keel Browser Bridge enabled; click to disable'
      : 'Keel Keel Browser Bridge disabled; click to enable',
  })
}

function enqueueToolbarWork(action: () => Promise<void>): void {
  const result = clickQueue.then(async () => {
    try {
      await action()
    } catch (error) {
      failure =
        error instanceof Error ? error.message : 'ACTIVATION_UPDATE_FAILED'
      await publishActivation().catch(() => undefined)
    }
  })
  clickQueue = result.catch(() => undefined)
}

export function startBrowserToolbarAction(): void {
  const action = extensionChrome.action
  if (!action) {
    return
  }
  action.onClicked.addListener(() => {
    enqueueToolbarWork(async () => {
      await initializeBrowserActivation()
      const next = !enabled
      try {
        await extensionChrome.storage.local.set({ [activationKey]: next })
      } catch (error) {
        failure =
          error instanceof Error ? error.message : 'ACTIVATION_WRITE_FAILED'
        await publishActivation()
        return
      }
      enabled = next
      failure = undefined
      for (const listener of listeners) {
        listener(enabled)
      }
      await publishActivation()
    })
  })
  enqueueToolbarWork(async () => {
    await initializeBrowserActivation()
    await publishActivation()
  })
}

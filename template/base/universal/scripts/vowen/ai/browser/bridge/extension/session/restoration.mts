import {
  browserSessionsRestorationMode,
  prepareBrowserSessionsRestorationSelection,
} from './restoration/selection.mts'

export function createBrowserSessionRestoration(
  restore: (preserve: boolean) => Promise<void>,
) {
  let restoration: Promise<void> | undefined

  function prepareSelection() {
    return prepareBrowserSessionsRestorationSelection(
      () => restoration !== undefined,
    )
  }

  function ensure(defaultPreserve: boolean): Promise<void> {
    restoration ??= (async () => {
      const selectedPreservation = await browserSessionsRestorationMode()
      await restore(selectedPreservation || defaultPreserve)
    })().catch(error => {
      restoration = undefined
      throw error
    })
    return restoration
  }

  return {
    __proto__: null,
    ensurePreserved: () => ensure(true),
    ensureRestored: () => ensure(false),
    prepareSelection,
  }
}

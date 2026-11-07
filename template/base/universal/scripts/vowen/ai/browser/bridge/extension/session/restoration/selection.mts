let startupRestorationSelection: Promise<boolean> | undefined
let startupRestorationSelectionFailed = false

export function prepareBrowserSessionsRestorationSelection(
  isRestoring: () => boolean,
): {
  reject(error: unknown): void
  resolve(preserve: boolean): void
} {
  if (
    !startupRestorationSelectionFailed &&
    (isRestoring() || startupRestorationSelection)
  ) {
    return { resolve() {}, reject() {} }
  }
  startupRestorationSelectionFailed = false
  let resolveSelection!: (preserve: boolean) => void
  let rejectSelection!: (error: unknown) => void
  let settled = false
  startupRestorationSelection = new Promise<boolean>((resolve, reject) => {
    resolveSelection = resolve
    rejectSelection = reject
  })
  void startupRestorationSelection.catch(() => undefined)
  const selectionPromise = startupRestorationSelection
  return {
    reject(error) {
      if (!settled && startupRestorationSelection === selectionPromise) {
        startupRestorationSelectionFailed = true
        settled = true
      }
      rejectSelection(error)
    },
    resolve(preserve) {
      if (!settled) {
        settled = true
        resolveSelection(preserve)
      }
    },
  }
}

export function browserSessionsRestorationMode(): Promise<boolean> {
  return startupRestorationSelection ?? Promise.resolve(false)
}

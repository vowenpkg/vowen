import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeRecord } from '../chrome.mts'

export function contextStatusText(status: BrowserBridgeRecord): string {
  const account =
    typeof status['account'] === 'string' ? status['account'].trim() : ''
  const pendingCount =
    typeof status['pending'] === 'number' ? status['pending'] : 0
  const recordCount =
    typeof status['recordCount'] === 'number' ? status['recordCount'] : 0
  const stale = status['stale'] === true
  if (!(pendingCount > 0) && (!account || stale)) {
    return ''
  }
  const state = typeof status['state'] === 'string' ? status['state'] : ''
  const observed =
    typeof status['observedAt'] === 'number' && status['observedAt'] > 0
      ? `${Math.max(0, Math.floor((Date.now() - status['observedAt']) / 60_000))} min ago`
      : ''
  const pending = pendingCount > 0 ? `${pendingCount} pending` : ''
  return [
    account,
    state,
    stale ? 'stale' : '',
    observed,
    pending,
    account && recordCount > 0 ? `${recordCount} records` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function actionableContextErrorText(
  status: BrowserBridgeRecord,
): string {
  switch (status['lastError']) {
    case 'authentication-changed':
      return 'The npm account changed. Sign in again and refresh.'
    case 'capture-failed':
      return 'Could not capture npm data. Refresh to try again.'
    case 'storage-budget':
    case 'storage-quota':
      return 'The npm session is full. Clear it before collecting more data.'
    default:
      return ''
  }
}

export function installNavigatorContextView(): void {
  const status = document.getElementById('npm-context-status')
  const error = document.getElementById('npm-context-error')
  const refresh = document.getElementById(
    'npm-context-refresh',
  ) as HTMLButtonElement | null
  const clear = document.getElementById(
    'npm-context-clear',
  ) as HTMLButtonElement | null
  const details = document.getElementById('npm-context')
  if (!status || !error || !refresh || !clear || !details) {
    return
  }
  function canClearContext(result: BrowserBridgeRecord | undefined): boolean {
    const state = result?.['state']
    return (
      Number(result?.['recordCount']) > 0 ||
      Number(result?.['pending']) > 0 ||
      (typeof result?.['account'] === 'string' &&
        result['account'].length > 0) ||
      (typeof state === 'string' && state !== 'empty' && state !== 'error')
    )
  }
  function isCollectingContext(
    result: BrowserBridgeRecord | undefined,
  ): boolean {
    return (
      typeof result?.['tabId'] !== 'number' ||
      result?.['state'] === 'collecting'
    )
  }
  async function update(action: 'status' | 'refresh' | 'clear') {
    refresh!.disabled = true
    clear!.disabled = true
    try {
      const result = await extensionChrome.runtime.sendMessage({
        operation: 'npm.context.view',
        action,
      })
      const statusText = contextStatusText(result ?? {})
      status!.textContent = statusText
      details!.hidden = !statusText
      error!.textContent = statusText
        ? actionableContextErrorText(result ?? {})
        : ''
      clear!.hidden = !canClearContext(result)
      refresh!.disabled = isCollectingContext(result)
    } catch {
      status!.textContent = ''
      error!.textContent = ''
      details!.hidden = true
      clear!.hidden = true
    } finally {
      clear!.disabled = false
    }
  }
  refresh.addEventListener('click', () => {
    void update('refresh')
  })
  clear.addEventListener('click', () => {
    void update('clear')
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void update('status')
    }
  })
  extensionChrome.storage.onChanged?.addListener((changes, areaName) => {
    if (
      areaName === 'session' &&
      Object.hasOwn(changes, 'keel.npm-context.v1') &&
      !document.hidden
    ) {
      void update('status')
    }
  })
  void update('status')
}

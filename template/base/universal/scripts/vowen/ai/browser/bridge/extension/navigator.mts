import { extensionChrome } from './chrome.mts'
import { installNavigatorContextView } from './navigator/context.mts'
import type { BrowserBridgeRecord } from './chrome.mts'

import {
  closePanelMenu,
  closeRouteHistory,
  disableApprovalButtons,
  enableApprovalButtons,
  helpStage,
  isActiveHelpView,
  loadRouteHistory,
  navigatorViewState,
  primaryActionLabel,
  renderHelpDetails,
  renderRouteStage,
  routeStages,
  terminalRouteStages,
} from './navigator/render.mts'
import type { RouteStage } from './navigator/render.mts'

const instanceId = crypto.randomUUID()

function installNavigatorPanelControls() {
  const historyToggle = document.getElementById(
    'history-toggle',
  ) as HTMLButtonElement | null
  const historySection = document.getElementById('history')
  if (historyToggle && historySection) {
    historyToggle.addEventListener('click', async () => {
      if (!navigatorViewState.routeHistoryLoaded) {
        await loadRouteHistory()
      }
      if (historyToggle.disabled) {
        return
      }
      const expanded = historyToggle.getAttribute('aria-expanded') === 'true'
      if (!expanded) {
        closePanelMenu()
      }
      historyToggle.setAttribute('aria-expanded', String(!expanded))
      historySection.hidden = expanded
    })
  }

  const menuToggle = document.getElementById(
    'panel-menu-toggle',
  ) as HTMLButtonElement | null
  const menu = document.getElementById('panel-menu')
  if (menuToggle && menu) {
    menuToggle.addEventListener('click', event => {
      event?.stopPropagation()
      if (menuToggle.disabled) {
        return
      }
      const expanded = menuToggle.getAttribute('aria-expanded') === 'true'
      if (!expanded) {
        closeRouteHistory()
      }
      menuToggle.setAttribute('aria-expanded', String(!expanded))
      menu.hidden = expanded
      if (!expanded) {
        const clearButton = document.getElementById(
          'history-clear',
        ) as HTMLButtonElement | null
        clearButton?.focus()
      }
    })
  }

  const clearHistory = document.getElementById(
    'history-clear',
  ) as HTMLButtonElement | null
  if (clearHistory) {
    clearHistory.addEventListener('click', async event => {
      event?.stopPropagation()
      if (clearHistory.disabled) {
        return
      }
      try {
        await extensionChrome.runtime.sendMessage({
          operation: 'help.clearHistory',
        })
        navigatorViewState.routeHistoryLoaded = false
        await loadRouteHistory()
      } catch {
        showTransientGuidance('Could not clear action history. Retry.')
      } finally {
        closePanelMenu({ restoreFocus: true })
      }
    })
  }

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('click', () => closePanelMenu())
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        if (!closeRouteHistory({ restoreFocus: true })) {
          closePanelMenu({ restoreFocus: true })
        }
      }
    })
  }
}

async function showNoActiveRoute() {
  navigatorViewState.activeRouteVisible = false
  document.getElementById('navigator-view')?.classList.add('idle')
  const route = document.getElementById('route')
  const routeDetails = document.getElementById('route-details')
  const stage = document.getElementById('stage')
  const guidance = document.getElementById('guidance')
  const controls = document.getElementById('controls')
  const routeMap = document.getElementById('route-map')
  if (route) {
    route.textContent = ''
  }
  if (routeDetails) {
    routeDetails.hidden = true
  }
  if (stage) {
    stage.hidden = true
  }
  if (guidance) {
    guidance.textContent = ''
    guidance.hidden = true
    guidance.classList.add('visually-hidden')
  }
  if (controls) {
    controls.hidden = true
  }
  if (routeMap) {
    routeMap.hidden = true
  }
  await loadRouteHistory()
  disableApprovalButtons()
}

function showTransientGuidance(message: string) {
  const guidance = document.getElementById('guidance')
  if (guidance) {
    guidance.textContent = message
    guidance.hidden = false
    guidance.classList.remove('visually-hidden')
  }
}

async function registeredHelpDetails(
  helpId: string,
): Promise<BrowserBridgeRecord | undefined> {
  try {
    const registration = await extensionChrome.runtime.sendMessage({
      helpId,
      instanceId,
      operation: 'help.view',
    })
    if (registration?.['ok'] !== true) {
      return undefined
    }
    return await extensionChrome.runtime.sendMessage({
      operation: 'help.details',
    })
  } catch {
    return undefined
  }
}

function resolutionState(
  result: BrowserBridgeRecord | undefined,
): RouteStage | undefined {
  const state = result?.['state']
  if (result?.['ok'] === false) {
    if (state === 'timed_out') {
      return 'expired'
    }
    if (state === 'rejected') {
      return 'interrupted'
    }
    if (state === 'cancelled' || state === 'expired') {
      return state
    }
    return undefined
  }
  if (result?.['ok'] !== true || typeof state !== 'string') {
    return undefined
  }
  return Object.hasOwn(routeStages, state) && state !== 'waiting'
    ? (state as RouteStage)
    : undefined
}

function watchHelpState(
  helpId: string,
  onDetails: (details: BrowserBridgeRecord) => void,
) {
  async function refresh() {
    let details
    try {
      details = await extensionChrome.runtime.sendMessage({
        operation: 'help.details',
      })
    } catch {}
    if (!isActiveHelpView(details, helpId)) {
      setTimeout(refresh, 500)
      return
    }
    onDetails(details)
    const stage = helpStage(details)
    if (stage && !terminalRouteStages.has(stage)) {
      setTimeout(refresh, 500)
    }
  }
  setTimeout(refresh, 500)
}

function installNavigatorRouteListener() {
  extensionChrome.runtime.onMessage.addListener(message => {
    const helpId = message['helpId']
    if (
      message['operation'] !== 'help.navigator.route' ||
      typeof helpId !== 'string' ||
      !helpId
    ) {
      return
    }
    const locationUrl = new URL(globalThis.location.href)
    if (
      locationUrl.pathname !== '/panel.html' ||
      locationUrl.search ||
      locationUrl.hash
    ) {
      return
    }
    globalThis.location.replace(
      extensionChrome.runtime.getURL(
        `panel.html?helpId=${encodeURIComponent(helpId)}`,
      ),
    )
  })
}

async function redirectPanelToCurrentRoute(locationUrl: URL): Promise<boolean> {
  if (
    locationUrl.pathname !== '/panel.html' ||
    (locationUrl.searchParams.size !== 0 &&
      (locationUrl.searchParams.size !== 1 ||
        !locationUrl.searchParams.get('helpId'))) ||
    locationUrl.hash
  ) {
    return false
  }
  try {
    const current = await extensionChrome.runtime.sendMessage({
      operation: 'help.current',
    })
    const helpId = current?.['helpId']
    if (
      typeof helpId !== 'string' ||
      !helpId ||
      helpId === locationUrl.searchParams.get('helpId')
    ) {
      setTimeout(() => void redirectPanelToCurrentRoute(locationUrl), 500)
      return false
    }
    globalThis.location.replace(
      extensionChrome.runtime.getURL(
        `panel.html?helpId=${encodeURIComponent(helpId)}`,
      ),
    )
    return true
  } catch {
    setTimeout(() => void redirectPanelToCurrentRoute(locationUrl), 500)
    return false
  }
}

function navigatorViewKind(pathname: string): 'panel' | 'tab' | undefined {
  if (pathname === '/panel.html') {
    return 'panel'
  }
  return pathname === '/route.html' ? 'tab' : undefined
}

async function initializeHelpView() {
  const locationUrl = new URL(globalThis.location.href)
  const helpId = locationUrl.searchParams.get('helpId')
  const viewKind = navigatorViewKind(locationUrl.pathname)
  if (!helpId && (await redirectPanelToCurrentRoute(locationUrl))) {
    return
  }
  if (!helpId || !viewKind) {
    await showNoActiveRoute()
    return
  }
  const details = await registeredHelpDetails(helpId)
  if (!isActiveHelpView(details, helpId)) {
    if (await redirectPanelToCurrentRoute(locationUrl)) {
      return
    }
    await showNoActiveRoute()
    return
  }
  navigatorViewState.activeRouteVisible = true
  renderHelpDetails(details)
  const stage = helpStage(details)!
  renderRouteStage(stage)
  let active = stage === 'waiting'
  const deadline = details.deadline
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  function scheduleExpiry() {
    expiryTimer = setTimeout(
      () => {
        active = false
        expiryTimer = undefined
        renderRouteStage('expired')
      },
      Math.min(deadline - Date.now(), 2_147_483_647),
    )
  }
  function stopExpiry() {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
  }
  if (active) {
    scheduleExpiry()
  }
  watchHelpState(helpId, nextDetails => {
    renderHelpDetails(nextDetails)
    const nextStage = helpStage(nextDetails)!
    renderRouteStage(nextStage)
    if (nextStage === 'waiting') {
      if (!active) {
        active = true
        enableApprovalButtons()
        scheduleExpiry()
      }
    } else {
      active = false
      stopExpiry()
    }
  })
  const continueButton = document.getElementById(
    'continue',
  ) as HTMLButtonElement | null
  if (continueButton) {
    continueButton.disabled = !active
    continueButton.addEventListener('click', async () => {
      if (!active || deadline <= Date.now()) {
        active = false
        stopExpiry()
        renderRouteStage('expired')
        return
      }
      continueButton.disabled = true
      let focused = false
      try {
        const result = await extensionChrome.runtime.sendMessage({
          operation: 'help.focus',
        })
        focused = result?.['ok'] === true
      } catch {}
      if (!active) {
        return
      }
      if (deadline <= Date.now()) {
        active = false
        stopExpiry()
        renderRouteStage('expired')
        return
      }
      continueButton.disabled = false
      showTransientGuidance(
        focused
          ? 'Route window focused. Return here when the website step is complete.'
          : 'Could not focus the route window. Retry, or return to the website manually.',
      )
    })
  }
  const completeButton = document.getElementById(
    'complete',
  ) as HTMLButtonElement | null
  if (completeButton) {
    completeButton.textContent = primaryActionLabel(details)
  }
  for (const [id, outcome] of [
    ['complete', 'completed'],
    ['cancel', 'cancelled'],
  ] as const) {
    const button = document.getElementById(id) as HTMLButtonElement | null
    if (!button) {
      continue
    }
    button.disabled = !active
    button.addEventListener('click', async () => {
      if (!active) {
        return
      }
      if (deadline <= Date.now()) {
        active = false
        stopExpiry()
        renderRouteStage('expired')
        return
      }
      disableApprovalButtons()
      showTransientGuidance(
        outcome === 'completed'
          ? 'Recording approval…'
          : 'Cancelling remaining work…',
      )
      try {
        const result = await extensionChrome.runtime.sendMessage({
          helpId,
          operation: 'help.resolve',
          outcome,
        })
        const resolvedState = resolutionState(result)
        if (resolvedState) {
          active = false
          stopExpiry()
          renderRouteStage(resolvedState)
          return
        }
        throw new Error('unacknowledged resolution')
      } catch {
        showTransientGuidance(
          'Approval was not recorded. Check the connection, then retry.',
        )
        enableApprovalButtons()
      }
    })
  }
}

installNavigatorRouteListener()
installNavigatorPanelControls()
installNavigatorContextView()
initializeHelpView()

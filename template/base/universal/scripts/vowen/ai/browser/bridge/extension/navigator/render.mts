import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeRecord } from '../chrome.mts'

export const navigatorViewState = {
  activeRouteVisible: false,
  routeHistoryLoaded: false,
}

export const routeStages = {
  applying: ['Applying change', 'Keel is applying the approved change.'],
  'approval-recorded': [
    'Approval recorded',
    'Keel recorded this approval and will apply the exact change shown.',
  ],
  cancelled: [
    'Action stopped',
    'Keel will not start any remaining work.',
  ],
  completed: ['Action completed', 'Keel verified the completed action.'],
  disconnected: [
    'Browser bridge disconnected',
    'Reconnect the browser bridge, then reopen this route.',
  ],
  expired: [
    'Approval expired',
    'Start the route again to create a new approval.',
  ],
  interrupted: [
    'Action interrupted',
    'The browser stopped before the route reached a verified result.',
  ],
  unknown: [
    'Result unknown',
    'Check the website state before you retry this route.',
  ],
  unsupported: [
    'Browser unsupported',
    'Update Chrome, then reopen this route.',
  ],
  verifying: ['Verifying result', 'Keel is checking the website result.'],
  waiting: ['Action needs you', 'Review this action before you continue.'],
  'wrong-profile': [
    'Wrong browser profile',
    'Open this route from the Chrome profile connected to Keel.',
  ],
} as const

export type RouteStage = keyof typeof routeStages

const actionLabels: Record<string, string> = {
  'github.ghcr.actions-access.apply': 'Update repository access',
  'github.ghcr.delete-package': 'Delete package',
  'github.ghcr.flip-public': 'Make package public',
}

export const terminalRouteStages = new Set<RouteStage>([
  'cancelled',
  'completed',
  'expired',
  'interrupted',
  'unknown',
])

function approvalButtons(): HTMLButtonElement[] {
  return ['complete', 'continue', 'cancel']
    .map(id => document.getElementById(id) as HTMLButtonElement | null)
    .filter((button): button is HTMLButtonElement => button !== null)
}

export function disableApprovalButtons() {
  for (const button of approvalButtons()) {
    button.disabled = true
  }
}

export function enableApprovalButtons() {
  for (const button of approvalButtons()) {
    button.disabled = false
  }
}

export function helpStage(
  details: BrowserBridgeRecord,
): RouteStage | undefined {
  const state = details['state']
  return typeof state === 'string' && Object.hasOwn(routeStages, state)
    ? (state as RouteStage)
    : state === undefined
      ? 'waiting'
      : undefined
}

export function isActiveHelpView(
  details: BrowserBridgeRecord | undefined,
  helpId: string,
): details is BrowserBridgeRecord & { deadline: number } {
  if (!details) {
    return false
  }
  const deadline = details['deadline']
  const stage = helpStage(details)
  return (
    stage !== undefined &&
    details['helpId'] === helpId &&
    typeof deadline === 'number' &&
    Number.isSafeInteger(deadline) &&
    (stage !== 'waiting' || deadline > Date.now()) &&
    typeof details['taskName'] === 'string' &&
    typeof details['target'] === 'string' &&
    typeof details['reason'] === 'string' &&
    (details['confirmationSummary'] === undefined ||
      (typeof details['confirmationSummary'] === 'string' &&
        typeof details['confirmationDigest'] === 'string'))
  )
}

export function primaryActionLabel(details: BrowserBridgeRecord): string {
  const summary = details['confirmationSummary']
  if (typeof summary === 'string') {
    const firstLine = summary.split(/\r?\n/u, 1)[0]?.trim()
    if (
      firstLine === 'Add trusted publisher' ||
      firstLine === 'Replace trusted publisher'
    ) {
      return firstLine
    }
  }
  const action = details['action']
  if (typeof action === 'string' && Object.hasOwn(actionLabels, action)) {
    return actionLabels[action]!
  }
  if (typeof summary === 'string') {
    const firstLine = summary.split(/\r?\n/u, 1)[0]?.trim()
    if (firstLine) {
      return firstLine
    }
  }
  return 'Complete route'
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function setElementHidden(id: string, config: { hidden: boolean }): void {
  const element = document.getElementById(id)
  if (element) {
    element.hidden = config.hidden
  }
}

function setParentHiddenWhenEmpty(id: string, value: unknown): void {
  const parent = document.getElementById(id)?.parentElement
  if (parent) {
    parent.hidden = !nonEmptyText(value)
  }
}

export function renderHelpDetails(details: BrowserBridgeRecord) {
  for (const [id, value] of [
    ['route', details['taskName']],
    ['destination', details['target']],
    ['instructions', details['reason']],
    ['mutation', details['confirmationSummary']],
    ['digest', details['confirmationDigest']],
  ] as const) {
    const element = document.getElementById(id)
    if (element) {
      element.textContent = typeof value === 'string' ? value : ''
    }
  }
  const summary = details['confirmationSummary']
  const digest = details['confirmationDigest']
  const hasSummary = nonEmptyText(summary)
  const hasDigest = nonEmptyText(digest)
  const detailsAvailable = [
    nonEmptyText(details['target']),
    nonEmptyText(details['reason']),
    hasSummary,
  ].some(Boolean)
  setParentHiddenWhenEmpty('destination', details['target'])
  setParentHiddenWhenEmpty('instructions', details['reason'])
  setParentHiddenWhenEmpty(
    'digest',
    hasSummary && hasDigest ? digest : undefined,
  )
  setElementHidden('route-details', { hidden: !detailsAvailable })
  setElementHidden('route-change', { hidden: !hasSummary })
}

/**
 * The route's happy path, in order. Every other stage is an outcome rather
 * than a step, so it halts the map instead of advancing it.
 */
const routeWaypoints = [
  ['waiting', 'Action needs you'],
  ['approval-recorded', 'Approval recorded'],
  ['applying', 'Applying change'],
  ['verifying', 'Verifying result'],
  ['completed', 'Action completed'],
] as const satisfies ReadonlyArray<readonly [RouteStage, string]>

/**
 * The marker state for one waypoint. A negative `currentIndex` means the stage
 * is off the happy path, so no waypoint is live.
 */
export function waypointState(index: number, currentIndex: number): string {
  if (currentIndex < 0) {
    return 'halted'
  }
  if (index < currentIndex) {
    return 'done'
  }
  return index === currentIndex ? 'current' : 'future'
}

function renderRouteWaypoints(stage: RouteStage) {
  const list = document.getElementById('waypoints')
  if (!list) {
    return
  }
  const { length: total } = routeWaypoints
  const currentIndex = routeWaypoints.findIndex(entry => entry[0] === stage)
  list.replaceChildren()
  for (let index = 0; index < total; index += 1) {
    const item = document.createElement('li')
    const state =
      stage === 'completed' ? 'done' : waypointState(index, currentIndex)
    item.className = `waypoint ${state}`
    if (state === 'current') {
      item.setAttribute('aria-current', 'step')
    }
    const marker = document.createElement('span')
    marker.className = 'marker'
    marker.textContent = String(index + 1)
    marker.setAttribute(
      'aria-label',
      `Step ${index + 1}${state === 'done' ? ', completed' : ''}`,
    )
    const label = document.createElement('span')
    label.className = 'waypoint-label'
    label.textContent = routeWaypoints[index]![1]
    item.append(marker, label)
    list.append(item)
  }
  const reached = currentIndex + 1
  const fill = document.getElementById('route-fill')
  if (fill) {
    fill.style.width = `${(reached / total) * 100}%`
    fill.style.setProperty(
      '--done-stop',
      reached > 0 ? `${((reached - 1) / reached) * 100}%` : '0%',
    )
  }
  const count = document.getElementById('route-count')
  if (count) {
    count.textContent = `${reached} / ${total}`
    count.classList.toggle('full', reached === total)
  }
}

export function renderRouteStage(stage: RouteStage) {
  const header = document.getElementById('route-header')
  if (header) {
    header.hidden = false
  }
  document.getElementById('navigator-view')?.classList.remove('idle')
  if (
    !navigatorViewState.routeHistoryLoaded ||
    terminalRouteStages.has(stage)
  ) {
    void loadRouteHistory()
  }
  const { 0: label, 1: message } = routeStages[stage]
  const stageElement = document.getElementById('stage')
  const guidance = document.getElementById('guidance')
  const controls = document.getElementById('controls')
  const routeMap = document.getElementById('route-map')
  const mappedStage = routeWaypoints.some(entry => entry[0] === stage)
  const instructions = document.getElementById('instructions')?.parentElement
  renderRouteWaypoints(stage)
  if (routeMap) {
    routeMap.hidden = false
  }
  if (stageElement) {
    stageElement.textContent = label
    stageElement.hidden = mappedStage
  }
  if (guidance) {
    guidance.textContent = message
    guidance.hidden = false
    guidance.classList.toggle('visually-hidden', mappedStage)
  }
  if (instructions) {
    instructions.hidden =
      stage !== 'waiting' ||
      !document.getElementById('instructions')?.textContent?.trim()
  }
  if (controls) {
    controls.hidden = stage !== 'waiting'
  }
  if (stage !== 'waiting') {
    disableApprovalButtons()
  }
}

function renderRouteHistory(history: BrowserBridgeRecord[]) {
  const toggle = document.getElementById(
    'history-toggle',
  ) as HTMLButtonElement | null
  const section = document.getElementById('history')
  const list = document.getElementById('history-list')
  if (!toggle || !section || !list) {
    return
  }
  const historyAvailable = history.length > 0
  const header = document.getElementById('route-header')
  if (header) {
    header.hidden = !(historyAvailable || navigatorViewState.activeRouteVisible)
  }
  const menuToggle = document.getElementById(
    'panel-menu-toggle',
  ) as HTMLButtonElement | null
  const clearHistory = document.getElementById(
    'history-clear',
  ) as HTMLButtonElement | null
  if (menuToggle) {
    menuToggle.disabled = !historyAvailable
    menuToggle.hidden = !historyAvailable
  }
  if (clearHistory) {
    clearHistory.disabled = !historyAvailable
    clearHistory.hidden = !historyAvailable
  }
  if (!historyAvailable) {
    closePanelMenu({ restoreFocus: true })
  }
  toggle.disabled = !historyAvailable
  if (toggle.disabled) {
    closeRouteHistory()
  }
  list.textContent = ''
  for (let index = 0, { length } = history; index < length; index += 1) {
    const record = history[index]!
    const item = document.createElement('li')
    const route = document.createElement('span')
    route.className = 'history-route'
    route.textContent = String(record['taskName'] ?? 'Browser action')
    const meta = document.createElement('span')
    meta.className = 'history-meta'
    const state = String(record['state'] ?? 'unknown')
    const target = String(record['target'] ?? '')
    const resolvedAt = Number(record['resolvedAt'])
    const date = Number.isFinite(resolvedAt)
      ? new Date(resolvedAt).toLocaleString()
      : ''
    meta.textContent = [state, target, date].filter(Boolean).join(' · ')
    item.append(route, meta)
    list.append(item)
  }
}

export async function loadRouteHistory() {
  try {
    const history = await extensionChrome.runtime.sendMessage({
      operation: 'help.history',
    })
    renderRouteHistory(Array.isArray(history) ? history : [])
  } catch {
    renderRouteHistory([])
  }
  navigatorViewState.routeHistoryLoaded = true
}

export function closePanelMenu(
  options?: { restoreFocus?: boolean | undefined } | undefined,
): boolean {
  const config = { __proto__: null, ...options }
  const { restoreFocus = false } = config
  const toggle = document.getElementById(
    'panel-menu-toggle',
  ) as HTMLButtonElement | null
  const menu = document.getElementById('panel-menu')
  const expanded = toggle?.getAttribute('aria-expanded') === 'true'
  if (toggle) {
    toggle.setAttribute('aria-expanded', 'false')
  }
  if (menu) {
    menu.hidden = true
  }
  if (expanded && restoreFocus) {
    if (toggle?.disabled) {
      document.getElementById('route')?.focus()
    } else {
      toggle?.focus()
    }
  }
  return expanded
}

export function closeRouteHistory(
  options?: { restoreFocus?: boolean | undefined } | undefined,
): boolean {
  const config = { __proto__: null, ...options }
  const { restoreFocus = false } = config
  const toggle = document.getElementById(
    'history-toggle',
  ) as HTMLButtonElement | null
  const history = document.getElementById('history')
  const expanded = toggle?.getAttribute('aria-expanded') === 'true'
  if (toggle) {
    toggle.setAttribute('aria-expanded', 'false')
  }
  if (history) {
    history.hidden = true
  }
  if (expanded && restoreFocus) {
    toggle?.focus()
  }
  return expanded
}

import { BROWSER_JEV_OPERATIONS } from './types.mts'
import type {
  BrowserJevNode,
  BrowserJevObservation,
  BrowserJevOperation,
} from './types.mts'

export interface BrowserJevActionSpace {
  readonly operations: readonly BrowserJevOperation[]
  readonly targets: Readonly<
    Partial<Record<BrowserJevOperation, readonly BrowserJevNode[]>>
  >
}

function supportsOperation(
  node: BrowserJevNode,
  operation: BrowserJevOperation,
): boolean {
  if (node.occluded || !node.enabled) {
    return false
  }
  const role = node.role.toLowerCase()
  if (operation === 'CLICK') {
    return ['button', 'link', 'menuitem', 'tab'].includes(role)
  }
  if (operation === 'TYPE_TEXT') {
    return ['combobox', 'searchbox', 'textbox'].includes(role)
  }
  if (operation === 'SELECT') {
    return role === 'combobox' && node.options.length > 0
  }
  if (operation === 'CHECK') {
    return role === 'checkbox' && node.selected !== true
  }
  if (operation === 'UNCHECK') {
    return role === 'checkbox' && node.selected === true
  }
  return operation === 'SCROLL' && node.scrollable
}

export function browserJevActionSpace(
  observation: BrowserJevObservation,
): BrowserJevActionSpace {
  const targets: Partial<
    Record<BrowserJevOperation, readonly BrowserJevNode[]>
  > = Object.create(null)
  for (const operation of BROWSER_JEV_OPERATIONS) {
    const compatible = observation.nodes.filter(node =>
      supportsOperation(node, operation),
    )
    if (compatible.length > 0) {
      targets[operation] = Object.freeze(compatible)
    }
  }
  const operations = BROWSER_JEV_OPERATIONS.filter(
    operation =>
      ['WAIT', 'DONE', 'BLOCKED'].includes(operation) ||
      targets[operation] !== undefined,
  )
  return Object.freeze({
    operations: Object.freeze(operations),
    targets: Object.freeze(targets),
  })
}

export function browserJevOperationNeedsTarget(
  operation: BrowserJevOperation,
): boolean {
  return !['WAIT', 'DONE', 'BLOCKED'].includes(operation)
}

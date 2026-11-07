import type { BrowserJevNode, BrowserJevObservation } from './types.mts'

export interface BrowserJevCompletionExpectation {
  readonly name: string
  readonly role: string
  readonly selected?: boolean | undefined
  readonly text?: string | undefined
  readonly value?: string | undefined
}

function matchingUsableNodes(
  observation: BrowserJevObservation,
  expectation: BrowserJevCompletionExpectation,
): readonly BrowserJevNode[] {
  return observation.nodes.filter(
    node =>
      node.enabled &&
      !node.occluded &&
      node.name === expectation.name &&
      node.role === expectation.role,
  )
}

function completionExpectationIsMeaningful(
  expectation: BrowserJevCompletionExpectation,
): boolean {
  return (
    expectation.selected !== undefined ||
    expectation.text !== undefined ||
    expectation.value !== undefined
  )
}

function completionValuesMatch(
  node: BrowserJevNode,
  expectation: BrowserJevCompletionExpectation,
): boolean {
  return (
    (expectation.selected === undefined ||
      node.selected === expectation.selected) &&
    (expectation.text === undefined || node.text === expectation.text) &&
    (expectation.value === undefined || node.value === expectation.value)
  )
}

function assertedCompletionValueChanged(
  before: BrowserJevNode,
  after: BrowserJevNode,
  expectation: BrowserJevCompletionExpectation,
): boolean {
  return (
    (expectation.selected !== undefined &&
      before.selected !== after.selected) ||
    (expectation.text !== undefined && before.text !== after.text) ||
    (expectation.value !== undefined && before.value !== after.value)
  )
}

export function verifyBrowserJevCompletion(
  before: BrowserJevObservation,
  after: BrowserJevObservation,
  expectation: BrowserJevCompletionExpectation,
): boolean {
  if (!completionExpectationIsMeaningful(expectation)) {
    return false
  }
  const beforeMatches = matchingUsableNodes(before, expectation)
  const afterMatches = matchingUsableNodes(after, expectation)
  if (beforeMatches.length !== 1 || afterMatches.length !== 1) {
    return false
  }
  const previous = beforeMatches[0]!
  const current = afterMatches[0]!
  return (
    completionValuesMatch(current, expectation) &&
    assertedCompletionValueChanged(previous, current, expectation)
  )
}

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  errorWithCause,
  findCauseByReference,
  getErrorCause,
  messageWithCauses,
  stackWithCauses,
} from '../../../../.vowen/scripts/errors/cause.mts'

class CustomError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CustomError'
  }
}

class OtherError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'OtherError'
  }
}

test('errorWithCause creates an Error with the provided message and cause', () => {
  const root = new Error('root cause')
  const wrapped = errorWithCause('outer message', root)
  assert.ok(wrapped instanceof Error)
  assert.equal(wrapped.message, 'outer message')
  assert.equal(wrapped.cause, root)

  const nonErrorCause = errorWithCause('with string', 'string-cause')
  assert.equal(nonErrorCause.cause, 'string-cause')
})

test('getErrorCause handles non-errors, missing causes, function causes, and error causes', () => {
  assert.equal(getErrorCause(null), undefined)
  assert.equal(getErrorCause('not an error'), undefined)
  assert.equal(getErrorCause({ cause: new Error('plain') }), undefined)
  assert.equal(getErrorCause(new Error('no cause')), undefined)
  assert.equal(
    getErrorCause(new Error('non-error cause', { cause: 'nope' })),
    undefined,
  )

  const cause = new Error('inner')
  const outer = new Error('outer', { cause })
  assert.equal(getErrorCause(outer), cause)

  const fnReturningError = new Error('fn error', {
    cause: () => cause,
  })
  assert.equal(getErrorCause(fnReturningError), cause)

  const fnReturningNonError = new Error('fn non-error', {
    cause: () => 'not an error',
  })
  assert.equal(getErrorCause(fnReturningNonError), undefined)

  const fnThrowing = new Error('fn throws', {
    cause: () => {
      throw new Error('boom')
    },
  })
  assert.equal(getErrorCause(fnThrowing), undefined)
})

test('findCauseByReference traverses cause chains and avoids cycles', () => {
  assert.equal(findCauseByReference('not an error', CustomError), undefined)

  const direct = new CustomError('direct')
  assert.equal(findCauseByReference(direct, CustomError), direct)

  const deepCustom = new CustomError('deep')
  const mid = new OtherError('mid', { cause: deepCustom })
  const top = new Error('top', { cause: mid })
  assert.equal(findCauseByReference(top, CustomError), deepCustom)
  assert.equal(findCauseByReference(top, OtherError), mid)

  class UnmatchedError extends Error {}
  assert.equal(findCauseByReference(top, UnmatchedError), undefined)

  const a = new Error('a')
  const b = new Error('b', { cause: a })
  a.cause = b
  assert.equal(findCauseByReference(a, CustomError), undefined)
})

test('messageWithCauses formats chains, function causes, empty messages, and cycles', () => {
  assert.equal(messageWithCauses(new Error('single')), 'single')
  assert.equal(messageWithCauses(new Error('')), '')

  const leaf = new Error('leaf')
  const mid = new Error('mid', { cause: leaf })
  const top = new Error('top', { cause: mid })
  assert.equal(messageWithCauses(top), 'top: mid: leaf')

  const fnSkipped = new Error('outer', {
    cause: () => new Error('skipped', { cause: new Error('grandchild') }),
  })
  assert.equal(messageWithCauses(fnSkipped), 'outer: grandchild')

  const fnLeaf = new Error('outer', {
    cause: () => new Error('skipped'),
  })
  assert.equal(messageWithCauses(fnLeaf), 'outer')

  const cycleA = new Error('cycleA')
  const cycleB = new Error('cycleB', { cause: cycleA })
  cycleA.cause = cycleB
  assert.equal(messageWithCauses(cycleA), 'cycleA: cycleB: cycleA: ...')

  const fnCycle = new Error('fnCycle')
  fnCycle.cause = () => fnCycle
  assert.equal(messageWithCauses(fnCycle), 'fnCycle: ...')
})

test('stackWithCauses joins stacks, skips missing stacks, and handles cycles', () => {
  const root = new Error('root')
  root.stack = 'Error: root\n    at root.ts:1'
  const outer = new Error('outer', { cause: root })
  outer.stack = 'Error: outer\n    at outer.ts:2'

  assert.equal(
    stackWithCauses(outer),
    'Error: outer\n    at outer.ts:2\ncaused by: Error: root\n    at root.ts:1',
  )

  const noStack = new Error('no stack', { cause: root })
  delete noStack.stack
  assert.equal(stackWithCauses(noStack), 'Error: root\n    at root.ts:1')

  const cycleA = new Error('cycleA')
  cycleA.stack = 'StackA'
  const cycleB = new Error('cycleB', { cause: cycleA })
  cycleB.stack = 'StackB'
  cycleA.cause = cycleB

  assert.equal(
    stackWithCauses(cycleA),
    'StackA\ncaused by: StackB\ncaused by: causes have become circular...',
  )
})

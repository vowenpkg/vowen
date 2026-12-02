import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import {
  formatMissingScopeArgument,
  parseScopeList,
  runScopeAdd,
  runScopeDrop,
} from '../../../../.vowen/scripts/registry/gh-scope-cli.mts'
import type { GhScopeIo } from '../../../../.vowen/scripts/registry/gh-scope-lease.mts'

interface CapturedLogs {
  error: string[]
  fail: string[]
  info: string[]
  success: string[]
}

function captureLogger(t: test.TestContext): CapturedLogs {
  const logger = getDefaultLogger()
  const logs: CapturedLogs = {
    error: [],
    fail: [],
    info: [],
    success: [],
  }
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })

  t.mock.method(logger, 'error', (message: unknown) => {
    logs.error.push(String(message))
    return logger
  })
  t.mock.method(logger, 'fail', (message: unknown) => {
    logs.fail.push(String(message))
    return logger
  })
  t.mock.method(logger, 'info', (message: unknown) => {
    logs.info.push(String(message))
    return logger
  })
  t.mock.method(logger, 'success', (message: unknown) => {
    logs.success.push(String(message))
    return logger
  })

  return logs
}

test('parseScopeList splits comma/whitespace-separated scopes and deduplicates', () => {
  assert.deepEqual(parseScopeList([]), [])
  assert.deepEqual(
    parseScopeList([
      'write:packages, workflow',
      '  read:org  ',
      '',
      'workflow,read:org',
      undefined as unknown as string,
    ]),
    ['write:packages', 'workflow', 'read:org'],
  )
})

test('formatMissingScopeArgument names the subcommand', () => {
  assert.equal(
    formatMissingScopeArgument('scope:add'),
    'gh:auth: scope:add needs a scope, e.g. `pnpm gh scope:add write:packages`.',
  )
  assert.equal(
    formatMissingScopeArgument('scope:drop'),
    'gh:auth: scope:drop needs a scope, e.g. `pnpm gh scope:drop write:packages`.',
  )
})

test('runScopeAdd rejects an empty scope list even with default options', async t => {
  const logs = captureLogger(t)
  process.exitCode = undefined

  const code = await runScopeAdd([])

  assert.equal(code, 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(logs.error, [formatMissingScopeArgument('scope:add')])
})

test('runScopeAdd is a no-op when every requested scope is already held', async t => {
  const logs = captureLogger(t)
  let grantCalled = false
  const io: GhScopeIo = {
    grant: async () => {
      grantCalled = true
    },
    readScopes: () => ['read:org', 'workflow'],
    revoke: () => {},
  }

  const code = await runScopeAdd(['workflow'], { io })

  assert.equal(code, 0)
  assert.equal(grantCalled, false)
  assert.deepEqual(logs.success, ['gh:auth: already carrying workflow.'])
})

test('runScopeAdd fails when read-back verification shows missing scopes', async t => {
  const logs = captureLogger(t)
  process.exitCode = undefined
  const grantedCalls: Array<readonly string[]> = []
  let readCount = 0
  const io: GhScopeIo = {
    grant: async scopes => {
      grantedCalls.push(scopes)
    },
    readScopes: () => {
      readCount += 1
      return readCount === 1 ? ['read:org'] : ['read:org']
    },
    revoke: () => {},
  }

  const code = await runScopeAdd(['read:org', 'write:packages'], { io })

  assert.equal(code, 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(grantedCalls, [['write:packages']])
  assert.equal(logs.info.length, 1)
  assert.match(logs.info[0]!, /granting write:packages/u)
  assert.equal(logs.fail.length, 1)
  assert.match(logs.fail[0]!, /did not come back carrying write:packages/u)
})

test('runScopeAdd succeeds when read-back confirms all requested scopes', async t => {
  const logs = captureLogger(t)
  const grantedCalls: Array<readonly string[]> = []
  let readCount = 0
  const io: GhScopeIo = {
    grant: async scopes => {
      grantedCalls.push(scopes)
    },
    readScopes: () => {
      readCount += 1
      return readCount === 1
        ? ['read:org']
        : ['read:org', 'workflow', 'write:packages']
    },
    revoke: () => {},
  }

  const code = await runScopeAdd(['workflow', 'write:packages'], { io })

  assert.equal(code, 0)
  assert.deepEqual(grantedCalls, [['workflow', 'write:packages']])
  assert.equal(logs.success.length, 1)
  assert.match(
    logs.success[0]!,
    /granted workflow and write:packages; the token now carries read:org, workflow, and write:packages.*pnpm gh scope:drop workflow write:packages/u,
  )
})

test('runScopeDrop rejects an empty scope list even with default options', async t => {
  const logs = captureLogger(t)
  process.exitCode = undefined

  const code = await runScopeDrop([])

  assert.equal(code, 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(logs.error, [formatMissingScopeArgument('scope:drop')])
})

test('runScopeDrop is a no-op when none of the requested scopes are held', async t => {
  const logs = captureLogger(t)
  let revokeCalled = false
  const io: GhScopeIo = {
    grant: async () => {},
    readScopes: () => ['read:org'],
    revoke: () => {
      revokeCalled = true
    },
  }

  const code = await runScopeDrop(['workflow'], { io })

  assert.equal(code, 0)
  assert.equal(revokeCalled, false)
  assert.deepEqual(logs.success, ['gh:auth: already not carrying workflow.'])
})

test('runScopeDrop fails when read-back shows stubborn scopes remain', async t => {
  const logs = captureLogger(t)
  process.exitCode = undefined
  const revokedCalls: Array<readonly string[]> = []
  let readCount = 0
  const io: GhScopeIo = {
    grant: async () => {},
    readScopes: () => {
      readCount += 1
      return readCount === 1
        ? ['read:org', 'workflow']
        : ['read:org', 'workflow']
    },
    revoke: scopes => {
      revokedCalls.push(scopes)
    },
  }

  const code = await runScopeDrop(['workflow', 'write:packages'], { io })

  assert.equal(code, 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(revokedCalls, [['workflow']])
  assert.equal(logs.fail.length, 1)
  assert.match(logs.fail[0]!, /still carries workflow after the drop/u)
  assert.match(logs.fail[0]!, /pnpm gh scope:drop workflow/u)
})

test('runScopeDrop reports remaining scopes or no scopes after successful drop', async t => {
  const logs = captureLogger(t)
  const revokedCalls: Array<readonly string[]> = []

  let firstRead = 0
  const ioWithRemaining: GhScopeIo = {
    grant: async () => {},
    readScopes: () => {
      firstRead += 1
      return firstRead === 1 ? ['read:org', 'workflow'] : ['read:org']
    },
    revoke: scopes => {
      revokedCalls.push(scopes)
    },
  }
  assert.equal(await runScopeDrop(['workflow'], { io: ioWithRemaining }), 0)

  let secondRead = 0
  const ioEmptyAfter: GhScopeIo = {
    grant: async () => {},
    readScopes: () => {
      secondRead += 1
      return secondRead === 1 ? ['workflow'] : []
    },
    revoke: scopes => {
      revokedCalls.push(scopes)
    },
  }
  assert.equal(await runScopeDrop(['workflow'], { io: ioEmptyAfter }), 0)

  assert.deepEqual(revokedCalls, [['workflow'], ['workflow']])
  assert.deepEqual(logs.success, [
    'gh:auth: dropped workflow; the token now carries read:org.',
    'gh:auth: dropped workflow; the token now carries no scopes.',
  ])
})

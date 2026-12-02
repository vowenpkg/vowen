import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  FORCED_AHEAD_ACTION_PINS,
  actionOwnerRepo,
  actionsLockPathFor,
  diffActionPins,
  lockYmlPathFor,
  parseActionsLock,
  partitionActionPinBumps,
  readFileSafe,
  soakGateCompile,
  type ActionPin,
  type ActionPinBump,
} from '../../../../.vowen/scripts/lib/gh-aw-action-pin-soak.mts'

const DAY_MS = 86_400_000

test('parseActionsLock parses valid entries and ignores malformed JSON/shapes', () => {
  assert.equal(parseActionsLock('').size, 0)
  assert.equal(parseActionsLock('{not-json').size, 0)
  assert.equal(parseActionsLock('null').size, 0)
  assert.equal(parseActionsLock('"string"').size, 0)
  assert.equal(parseActionsLock('{}').size, 0)
  assert.equal(parseActionsLock('{"entries":null}').size, 0)
  assert.equal(parseActionsLock('{"entries":"bad"}').size, 0)

  const parsed = parseActionsLock(
    JSON.stringify({
      entries: {
        'actions/checkout@v4': {
          repo: 'actions/checkout',
          sha: 'a'.repeat(40),
          version: 'v4',
        },
        badNull: null,
        badPrimitive: 'skip',
        missingSha: { repo: 'actions/setup-node', version: 'v4' },
        nonStringVersion: {
          repo: 'actions/cache',
          sha: 'b'.repeat(40),
          version: 4,
        },
      },
    }),
  )

  assert.equal(parsed.size, 1)
  assert.deepEqual(parsed.get('actions/checkout'), {
    repo: 'actions/checkout',
    sha: 'a'.repeat(40),
    version: 'v4',
  })
})

test('actionOwnerRepo normalizes owner/repo/subpath and keeps short inputs', () => {
  assert.equal(actionOwnerRepo('actions/checkout'), 'actions/checkout')
  assert.equal(
    actionOwnerRepo('github/codeql-action/upload-sarif'),
    'github/codeql-action',
  )
  assert.equal(actionOwnerRepo('single-segment'), 'single-segment')
})

test('diffActionPins returns sorted bumps for new or changed SHAs', () => {
  const before = new Map<string, ActionPin>([
    [
      'actions/checkout',
      { repo: 'actions/checkout', sha: '111', version: 'v4' },
    ],
    ['actions/cache', { repo: 'actions/cache', sha: '222', version: 'v4' }],
    ['actions/removed', { repo: 'actions/removed', sha: '333', version: 'v1' }],
  ])
  const after = new Map<string, ActionPin>([
    [
      'actions/checkout',
      { repo: 'actions/checkout', sha: '111', version: 'v4.1' },
    ],
    ['zeta/action', { repo: 'zeta/action', sha: '999', version: 'v2' }],
    ['actions/cache', { repo: 'actions/cache', sha: '444', version: 'v5' }],
  ])

  assert.deepEqual(diffActionPins(before, after), [
    { newSha: '444', oldSha: '222', repo: 'actions/cache', version: 'v5' },
    { newSha: '999', oldSha: undefined, repo: 'zeta/action', version: 'v2' },
  ])
})

test('partitionActionPinBumps classifies exempt, advanced, and held bumps', () => {
  assert.ok(FORCED_AHEAD_ACTION_PINS instanceof Set)

  const now = new Date('2026-06-15T12:00:00.000Z')
  const soakDays = 7
  const soakMs = soakDays * DAY_MS

  const vowenBump: ActionPinBump = {
    newSha: 'aaa',
    oldSha: '000',
    repo: 'example-org/vowen-action',
    version: 'v1',
  }
  const forcedBump: ActionPinBump = {
    newSha: 'bbb',
    oldSha: undefined,
    repo: 'actions/forced',
    version: 'v2',
  }
  const oldEnoughBump: ActionPinBump = {
    newSha: 'ccc',
    oldSha: '111',
    repo: 'actions/checkout/sub',
    version: 'v4',
  }
  const exactBoundaryBump: ActionPinBump = {
    newSha: 'ddd',
    oldSha: '222',
    repo: 'actions/setup-node',
    version: 'v4',
  }
  const tooYoungBump: ActionPinBump = {
    newSha: 'eee',
    oldSha: '333',
    repo: 'actions/young',
    version: 'v3',
  }
  const missingDateBump: ActionPinBump = {
    newSha: 'fff',
    oldSha: undefined,
    repo: 'actions/missing-date',
    version: 'v1',
  }
  const invalidDateBump: ActionPinBump = {
    newSha: 'ggg',
    oldSha: undefined,
    repo: 'actions/invalid-date',
    version: 'v1',
  }

  const resolvedCalls: Array<[string, string]> = []
  const partition = partitionActionPinBumps({
    bumps: [
      vowenBump,
      forcedBump,
      oldEnoughBump,
      exactBoundaryBump,
      tooYoungBump,
      missingDateBump,
      invalidDateBump,
    ],
    forcedAhead: new Set(['actions/forced@v2']),
    now,
    resolveCommitDate: (ownerRepo, sha) => {
      resolvedCalls.push([ownerRepo, sha])
      switch (sha) {
        case 'ccc':
          return new Date(now.getTime() - 10 * DAY_MS)
        case 'ddd':
          return new Date(now.getTime() - soakMs)
        case 'eee':
          return new Date(now.getTime() - 2 * DAY_MS)
        case 'ggg':
          return new Date('not-a-date')
        default:
          return undefined
      }
    },
    soakDays,
  })

  assert.deepEqual(resolvedCalls, [
    ['actions/checkout', 'ccc'],
    ['actions/setup-node', 'ddd'],
    ['actions/young', 'eee'],
    ['actions/missing-date', 'fff'],
    ['actions/invalid-date', 'ggg'],
  ])
  assert.deepEqual(partition.exempt, [vowenBump, forcedBump])
  assert.deepEqual(partition.advanced, [oldEnoughBump, exactBoundaryBump])
  assert.equal(partition.held.length, 3)
  assert.deepEqual(partition.held[0], {
    bump: tooYoungBump,
    committedAt: new Date(now.getTime() - 2 * DAY_MS),
    remainingMs: 5 * DAY_MS,
  })
  assert.deepEqual(partition.held[1], {
    bump: missingDateBump,
    committedAt: undefined,
    remainingMs: soakMs,
  })
  assert.deepEqual(partition.held[2], {
    bump: invalidDateBump,
    committedAt: undefined,
    remainingMs: soakMs,
  })

  // Default forcedAhead uses FORCED_AHEAD_ACTION_PINS.
  const defaultPartition = partitionActionPinBumps({
    bumps: [forcedBump],
    now,
    resolveCommitDate: () => undefined,
    soakDays: 7,
  })
  assert.equal(defaultPartition.held.length, 1)
  assert.equal(defaultPartition.exempt.length, 0)
})

test('actionsLockPathFor, lockYmlPathFor, and readFileSafe handle paths and missing files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-paths-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const mdPath = path.join(dir, '.github', 'workflows', 'ci.md')
  assert.equal(
    actionsLockPathFor(mdPath),
    path.join(dir, '.github', 'aw', 'actions-lock.json'),
  )
  assert.equal(
    lockYmlPathFor(mdPath),
    path.join(dir, '.github', 'workflows', 'ci.lock.yml'),
  )
  assert.equal(lockYmlPathFor('/tmp/no-md.txt'), '/tmp/no-md.txt')

  const existing = path.join(dir, 'hello.txt')
  writeFileSync(existing, 'world', 'utf8')
  assert.equal(readFileSafe(existing), 'world')
  assert.equal(readFileSafe(path.join(dir, 'absent.txt')), '')
})

test('soakGateCompile returns early when there are no bumps or no held pins', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-noop-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const workflowsDir = path.join(dir, '.github', 'workflows')
  const awDir = path.join(dir, '.github', 'aw')
  mkdirSync(workflowsDir, { recursive: true })
  mkdirSync(awDir, { recursive: true })

  const mdPath = path.join(workflowsDir, 'ci.md')
  const lockPath = actionsLockPathFor(mdPath)
  const lockYmlPath = lockYmlPathFor(mdPath)

  // No lock file before or after -> 0 bumps.
  assert.deepEqual(
    soakGateCompile({
      beforeContents: new Map(),
      mdPath,
      outputPaths: [lockPath, lockYmlPath],
      resolveCommitDate: () => undefined,
    }),
    [],
  )

  // Exempt/soaked bump -> 0 held, files remain untouched on disk.
  const beforeLock = JSON.stringify({ entries: {} })
  const afterLock = JSON.stringify({
    entries: {
      'actions/checkout@v4': {
        repo: 'actions/checkout',
        sha: '111',
        version: 'v4',
      },
      'example-org/act@v1': {
        repo: 'example-org/act',
        sha: '222',
        version: 'v1',
      },
    },
  })
  writeFileSync(lockPath, afterLock, 'utf8')
  writeFileSync(lockYmlPath, 'compiled', 'utf8')

  const held = soakGateCompile({
    beforeContents: new Map([[lockPath, beforeLock]]),
    mdPath,
    outputPaths: [lockPath, lockYmlPath],
    resolveCommitDate: () => new Date(0),
  })
  assert.deepEqual(held, [])
  assert.equal(readFileSync(lockPath, 'utf8'), afterLock)
  assert.equal(readFileSync(lockYmlPath, 'utf8'), 'compiled')
})

test('soakGateCompile rolls back changed snapshot files (including read-only) and deletes fresh outputs when held', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-hold-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const workflowsDir = path.join(dir, '.github', 'workflows')
  const awDir = path.join(dir, '.github', 'aw')
  mkdirSync(workflowsDir, { recursive: true })
  mkdirSync(awDir, { recursive: true })

  const mdPath = path.join(workflowsDir, 'ci.md')
  const lockPath = actionsLockPathFor(mdPath)
  const lockYmlPath = lockYmlPathFor(mdPath)
  const unchangedReadonlyPath = path.join(workflowsDir, 'unchanged.yml')
  const freshPath = path.join(workflowsDir, 'fresh.lock.yml')
  const missingFreshPath = path.join(workflowsDir, 'never-created.yml')

  const priorLock = JSON.stringify({
    entries: {
      'actions/checkout@v4': {
        repo: 'actions/checkout',
        sha: 'oldsha',
        version: 'v4',
      },
    },
  })
  const nextLock = JSON.stringify({
    entries: {
      'actions/checkout@v5': {
        repo: 'actions/checkout',
        sha: 'newsha',
        version: 'v5',
      },
    },
  })

  // lockPath is locked 0o444 on disk with new content; unchangedReadonlyPath is
  // locked 0o444 with unchanged content; freshPath was created by compile.
  writeFileSync(lockPath, nextLock, 'utf8')
  chmodSync(lockPath, 0o444)
  writeFileSync(unchangedReadonlyPath, 'stay-same', 'utf8')
  chmodSync(unchangedReadonlyPath, 0o444)
  writeFileSync(freshPath, 'fresh-content', 'utf8')

  const beforeContents = new Map<string, string>([
    [lockPath, priorLock],
    [unchangedReadonlyPath, 'stay-same'],
  ])

  const held = soakGateCompile({
    beforeContents,
    mdPath,
    outputPaths: [lockPath, lockYmlPath, freshPath, missingFreshPath],
    resolveCommitDate: () => new Date(),
  })

  assert.equal(held.length, 1)
  assert.equal(held[0]?.bump.repo, 'actions/checkout')
  assert.equal(held[0]?.bump.oldSha, 'oldsha')
  assert.equal(held[0]?.bump.newSha, 'newsha')

  // Restored prior content and preserved 0o444 lock mode.
  assert.equal(readFileSync(lockPath, 'utf8'), priorLock)
  assert.equal(statSync(lockPath).mode & 0o777, 0o444)
  assert.equal(readFileSync(unchangedReadonlyPath, 'utf8'), 'stay-same')
  assert.equal(existsSync(freshPath), false)
  assert.equal(existsSync(missingFreshPath), false)
})

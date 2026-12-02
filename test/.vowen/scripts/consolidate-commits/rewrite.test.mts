import assert from 'node:assert/strict'
import test from 'node:test'

import {
  type LogicalGroup,
  commitLogicalGroups,
  parseChangedPathStatuses,
  rewriteRangeIntoLogicalCommits,
  stageLogicalGroup,
} from '../../../../.vowen/scripts/consolidate-commits/rewrite.mts'

const BASE_SHA = 'base000000000000'
const WORK_TIP = 'work111111111111'
const ORIGINAL_TIP = 'orig222222222222'
const ORIGINAL_TREE = 'tree333333333333'
const BUMP_TIP = 'bump444444444444'

test('parseChangedPathStatuses parses tab-delimited statuses and ignores empty or malformed lines', () => {
  assert.deepEqual(parseChangedPathStatuses(''), new Map())

  const parsed = parseChangedPathStatuses(
    'M\tsrc/a.ts\r\nA\tsrc/b.ts\nD\tsrc/c.ts\nmalformed-no-tab\n\tleading-tab\n',
  )
  assert.deepEqual(
    parsed,
    new Map([
      ['src/a.ts', 'M'],
      ['src/b.ts', 'A'],
      ['src/c.ts', 'D'],
    ]),
  )
})

test('stageLogicalGroup stages present paths via reset and deletions via rm --cached', () => {
  const calls: Array<{ args: readonly string[]; what: string }> = []
  const statusByPath = new Map([
    ['a.ts', 'M'],
    ['b.ts', 'D'],
    ['c.ts', 'A'],
  ])

  stageLogicalGroup({
    execOrDie: (args, what) => {
      calls.push({ args, what })
      return ''
    },
    group: { paths: ['a.ts', 'b.ts', 'c.ts'], scope: 'core' },
    statusByPath,
    workTip: WORK_TIP,
  })
  assert.deepEqual(calls, [
    {
      args: ['reset', '-q', WORK_TIP, '--', 'a.ts', 'c.ts'],
      what: 'stage group core',
    },
    {
      args: ['rm', '-q', '--cached', '--ignore-unmatch', '--', 'b.ts'],
      what: 'stage deletions for group core',
    },
  ])

  const presentOnlyCalls: string[][] = []
  stageLogicalGroup({
    execOrDie: args => {
      presentOnlyCalls.push([...args])
      return ''
    },
    group: { paths: ['a.ts'], scope: 'only-present' },
    statusByPath,
    workTip: WORK_TIP,
  })
  assert.deepEqual(presentOnlyCalls, [['reset', '-q', WORK_TIP, '--', 'a.ts']])

  const deletedOnlyCalls: string[][] = []
  stageLogicalGroup({
    execOrDie: args => {
      deletedOnlyCalls.push([...args])
      return ''
    },
    group: { paths: ['b.ts'], scope: 'only-deleted' },
    statusByPath,
    workTip: WORK_TIP,
  })
  assert.deepEqual(deletedOnlyCalls, [
    ['rm', '-q', '--cached', '--ignore-unmatch', '--', 'b.ts'],
  ])
})

test('commitLogicalGroups stages and commits each group in order with --no-verify', () => {
  const calls: Array<{ args: readonly string[]; what: string }> = []
  const groups: LogicalGroup[] = [
    { paths: ['a.ts'], scope: 'alpha' },
    { paths: ['b.ts'], scope: 'beta' },
  ]
  commitLogicalGroups({
    execOrDie: (args, what) => {
      calls.push({ args, what })
      return ''
    },
    groups,
    messageFor: g => `chore(${g.scope}): regroup`,
    statusByPath: new Map([
      ['a.ts', 'M'],
      ['b.ts', 'D'],
    ]),
    workTip: WORK_TIP,
  })
  assert.deepEqual(calls, [
    {
      args: ['reset', '-q', WORK_TIP, '--', 'a.ts'],
      what: 'stage group alpha',
    },
    {
      args: ['commit', '--no-verify', '-m', 'chore(alpha): regroup'],
      what: 'commit group alpha',
    },
    {
      args: ['rm', '-q', '--cached', '--ignore-unmatch', '--', 'b.ts'],
      what: 'stage deletions for group beta',
    },
    {
      args: ['commit', '--no-verify', '-m', 'chore(beta): regroup'],
      what: 'commit group beta',
    },
  ])
})

test('rewriteRangeIntoLogicalCommits succeeds with and without bumpTip when tree matches', () => {
  const withoutBumpCalls: string[][] = []
  const noBumpOutcome = rewriteRangeIntoLogicalCommits({
    base: BASE_SHA,
    bumpTip: undefined,
    exec: () => {
      throw new Error('restore path should not run')
    },
    execOrDie: args => {
      withoutBumpCalls.push([...args])
      if (args[0] === 'diff') {
        return ''
      }
      if (args[0] === 'rev-parse') {
        return ORIGINAL_TREE
      }
      return ''
    },
    groups: [{ paths: ['a.ts'], scope: 'alpha' }],
    messageFor: g => `chore(${g.scope}): msg`,
    originalTip: ORIGINAL_TIP,
    originalTree: ORIGINAL_TREE,
    statusByPath: new Map([['a.ts', 'M']]),
    workTip: WORK_TIP,
  })
  assert.deepEqual(noBumpOutcome, { kind: 'rewritten' })
  assert.deepEqual(withoutBumpCalls, [
    ['reset', '--hard', WORK_TIP],
    ['reset', '--soft', BASE_SHA],
    ['reset', '-q', BASE_SHA, '--', '.'],
    ['reset', '-q', WORK_TIP, '--', 'a.ts'],
    ['commit', '--no-verify', '-m', 'chore(alpha): msg'],
    ['diff', '--stat', 'HEAD', WORK_TIP],
    ['rev-parse', 'HEAD^{tree}'],
  ])

  const withBumpCalls: string[][] = []
  const withBumpOutcome = rewriteRangeIntoLogicalCommits({
    base: BASE_SHA,
    bumpTip: BUMP_TIP,
    exec: () => ({ status: 0, stderr: '', stdout: '' }),
    execOrDie: args => {
      withBumpCalls.push([...args])
      if (args[0] === 'rev-parse') {
        return ORIGINAL_TREE
      }
      return ''
    },
    groups: [{ paths: ['a.ts'], scope: 'alpha' }],
    messageFor: g => `chore(${g.scope}): msg`,
    originalTip: ORIGINAL_TIP,
    originalTree: ORIGINAL_TREE,
    statusByPath: new Map([['a.ts', 'M']]),
    workTip: WORK_TIP,
  })
  assert.deepEqual(withBumpOutcome, { kind: 'rewritten' })
  assert.ok(
    withBumpCalls.some(
      args => args[0] === 'cherry-pick' && args[1] === BUMP_TIP,
    ),
  )
})

test('rewriteRangeIntoLogicalCommits restores originalTip on leftover content, tree mismatch, or command failure', () => {
  const restoreCalls: string[][] = []
  const leftoverOutcome = rewriteRangeIntoLogicalCommits({
    base: BASE_SHA,
    bumpTip: undefined,
    exec: args => {
      restoreCalls.push([...args])
      return { status: 0, stderr: '', stdout: '' }
    },
    execOrDie: args => {
      if (args[0] === 'diff') {
        return ' ungrouped.ts | 2 +-\n'
      }
      return ''
    },
    groups: [{ paths: ['a.ts'], scope: 'alpha' }],
    messageFor: g => `chore(${g.scope}): msg`,
    originalTip: ORIGINAL_TIP,
    originalTree: ORIGINAL_TREE,
    statusByPath: new Map([['a.ts', 'M']]),
    workTip: WORK_TIP,
  })
  assert.deepEqual(leftoverOutcome, {
    error: 'ungrouped content remains:\n ungrouped.ts | 2 +-\n',
    kind: 'restored',
  })
  assert.deepEqual(restoreCalls, [
    ['cherry-pick', '--abort'],
    ['reset', '--hard', ORIGINAL_TIP],
  ])

  const mismatchRestoreCalls: string[][] = []
  const treeMismatchOutcome = rewriteRangeIntoLogicalCommits({
    base: BASE_SHA,
    bumpTip: BUMP_TIP,
    exec: args => {
      mismatchRestoreCalls.push([...args])
      return { status: 0, stderr: '', stdout: '' }
    },
    execOrDie: args => {
      if (args[0] === 'rev-parse') {
        return 'different-tree'
      }
      return ''
    },
    groups: [{ paths: ['a.ts'], scope: 'alpha' }],
    messageFor: g => `chore(${g.scope}): msg`,
    originalTip: ORIGINAL_TIP,
    originalTree: ORIGINAL_TREE,
    statusByPath: new Map([['a.ts', 'M']]),
    workTip: WORK_TIP,
  })
  assert.deepEqual(treeMismatchOutcome, {
    error: 'final tree differs from the original tip',
    kind: 'restored',
  })
  assert.deepEqual(mismatchRestoreCalls, [
    ['cherry-pick', '--abort'],
    ['reset', '--hard', ORIGINAL_TIP],
  ])

  const threwRestoreCalls: string[][] = []
  const threwOutcome = rewriteRangeIntoLogicalCommits({
    base: BASE_SHA,
    bumpTip: BUMP_TIP,
    exec: args => {
      threwRestoreCalls.push([...args])
      return { status: 0, stderr: '', stdout: '' }
    },
    execOrDie: args => {
      if (args[0] === 'cherry-pick') {
        throw new Error('cherry-pick conflict')
      }
      return ''
    },
    groups: [{ paths: ['a.ts'], scope: 'alpha' }],
    messageFor: g => `chore(${g.scope}): msg`,
    originalTip: ORIGINAL_TIP,
    originalTree: ORIGINAL_TREE,
    statusByPath: new Map([['a.ts', 'M']]),
    workTip: WORK_TIP,
  })
  assert.deepEqual(threwOutcome, {
    error: 'cherry-pick conflict',
    kind: 'restored',
  })
  assert.deepEqual(threwRestoreCalls, [
    ['cherry-pick', '--abort'],
    ['reset', '--hard', ORIGINAL_TIP],
  ])
})

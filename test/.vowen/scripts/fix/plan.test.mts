import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  orderFixSteps,
  parseFixContext,
  shouldSkipCleanScope,
} from '../../../../.vowen/scripts/fix/plan.mts'
import type { FixStep } from '../../../../.vowen/scripts/fix/plan.mts'

test('shouldSkipCleanScope skips only when no selectors, explicit files, or discovered files exist', () => {
  assert.equal(shouldSkipCleanScope([], []), true)
  assert.equal(shouldSkipCleanScope(['--quiet'], []), true)
  assert.equal(shouldSkipCleanScope(['--all'], []), false)
  assert.equal(shouldSkipCleanScope(['--repo'], []), false)
  assert.equal(shouldSkipCleanScope(['src/a.ts'], []), false)
  assert.equal(shouldSkipCleanScope([], ['src/a.ts']), false)
})

test('parseFixContext parses domains, flags, lanes, ranges, and files', () => {
  const root = '/workspace/repo'

  const coverCtx = parseFixContext(
    'cover',
    ['--lane', 'fast', '--js', '--no-ai', '--quiet', '--range=HEAD~1..HEAD'],
    root,
    { discovered: ['src/b.ts', 'src/b.ts', './src/a.ts'] },
  )
  assert.equal(coverCtx.domain, 'cover')
  assert.equal(coverCtx.lane, 'fast')
  assert.equal(coverCtx.jsOnly, true)
  assert.equal(coverCtx.noAi, true)
  assert.equal(coverCtx.repoOnly, false)
  assert.equal(coverCtx.all, false)
  assert.deepEqual(coverCtx.args, ['--quiet', '--range=HEAD~1..HEAD'])
  assert.deepEqual(coverCtx.files, ['src/b.ts', 'src/a.ts'])
  assert.equal(coverCtx.scope, 'modified')

  const testCtx = parseFixContext('test', ['--lane=mid', '--staged'], root)
  assert.equal(testCtx.lane, 'mid')
  assert.equal(testCtx.scope, 'staged')

  const positionalLaneCtx = parseFixContext('test', ['slow', 'src/x.ts'], root)
  assert.equal(positionalLaneCtx.lane, 'slow')
  assert.deepEqual(positionalLaneCtx.files, ['src/x.ts'])

  const allCtx = parseFixContext('fix', ['--all'], root, {
    discovered: ['ignored.ts'],
  })
  assert.equal(allCtx.all, true)
  assert.equal(allCtx.scope, 'all')

  const explicitAllCtx = parseFixContext('fix', ['--all', 'src/only.ts'], root)
  assert.equal(explicitAllCtx.all, false)
  assert.deepEqual(explicitAllCtx.files, ['src/only.ts'])

  const repoCtx = parseFixContext('fix', ['--repo', '--changed'], root)
  assert.equal(repoCtx.repoOnly, true)
  assert.deepEqual(repoCtx.args, ['--changed'])
})

test('parseFixContext rejects invalid lanes, options, selectors, and escaping paths', () => {
  const root = '/workspace/repo'

  assert.throws(
    () => parseFixContext('test', ['--lane'], root),
    /Invalid repair lane/,
  )
  assert.throws(
    () => parseFixContext('test', ['--lane=invalid'], root),
    /Invalid repair lane/,
  )
  assert.throws(
    () => parseFixContext('test', ['--lane', 'fast', '--lane', 'slow'], root),
    /Invalid repair lane/,
  )
  assert.throws(
    () => parseFixContext('fix', ['--lane=fast'], root),
    /Invalid repair lane/,
  )
  assert.throws(
    () => parseFixContext('fix', ['--range='], root),
    /Invalid repair range/,
  )
  assert.throws(
    () => parseFixContext('fix', ['--unknown-flag'], root),
    /Unknown repair option/,
  )
  assert.throws(
    () => parseFixContext('fix', ['--all', '--staged'], root),
    /Conflicting repair selectors/,
  )
  assert.throws(
    () => parseFixContext('fix', ['--js', '--repo'], root),
    /Conflicting repair selectors/,
  )
  assert.throws(
    () => parseFixContext('fix', ['../outside.ts'], root),
    /Repair scope escapes the repository/,
  )
  assert.throws(
    () => parseFixContext('fix', [path.resolve(root, '..')], root),
    /Repair scope escapes the repository/,
  )
})

test('orderFixSteps orders phases, resolves diamond dependencies, and deduplicates identical steps', () => {
  const shared: FixStep = {
    id: 'repair:shared',
    phase: 'repair',
    run: () => 0,
  }
  const genA: FixStep = {
    dependsOn: ['repair:shared'],
    id: 'gen:a',
    phase: 'generate',
    run: () => 0,
  }
  const genB: FixStep = {
    dependsOn: ['repair:shared'],
    id: 'gen:b',
    phase: 'generate',
    run: () => 0,
  }
  const verify: FixStep = {
    command: { args: [], command: 'echo' },
    dependsOn: ['gen:a', 'gen:b'],
    id: 'verify:all',
    phase: 'verify',
    verifies: ['repair:shared'],
  }
  const missing: FixStep = {
    id: 'build:missing',
    missingHandler: {
      checkId: 'c1',
      locations: ['a.ts'],
      reason: 'missing',
      suggestedHandler: 'add handler',
    },
    phase: 'build',
  }

  const ordered = orderFixSteps([verify, missing, genB, genA, shared, shared])

  assert.deepEqual(
    ordered.map(s => s.id),
    ['repair:shared', 'gen:b', 'gen:a', 'build:missing', 'verify:all'],
  )
})

test('orderFixSteps rejects duplicate, invalid, cyclic, or mis-targeted steps', () => {
  assert.throws(
    () =>
      orderFixSteps([
        { id: 'dup', phase: 'repair', run: () => 0 },
        { id: 'dup', phase: 'repair', run: () => 0 },
      ]),
    /Duplicate repair phase/,
  )

  assert.throws(
    () => orderFixSteps([{ id: '', phase: 'repair', run: () => 0 }]),
    /Invalid repair phase/,
  )
  assert.throws(
    () =>
      orderFixSteps([
        { id: 'bad-phase', phase: 'nope' as FixStep['phase'], run: () => 0 },
      ]),
    /Invalid repair phase/,
  )
  assert.throws(
    () => orderFixSteps([{ id: 'no-exec', phase: 'repair' }]),
    /Invalid repair phase/,
  )
  assert.throws(
    () =>
      orderFixSteps([
        {
          command: { args: [], command: 'echo' },
          id: 'both-exec',
          phase: 'repair',
          run: () => 0,
        },
      ]),
    /Invalid repair phase/,
  )
  assert.throws(
    () =>
      orderFixSteps([
        {
          id: 'missing-and-run',
          missingHandler: {
            checkId: 'c',
            locations: [],
            reason: 'r',
            suggestedHandler: 's',
          },
          phase: 'repair',
          run: () => 0,
        },
      ]),
    /Invalid repair phase/,
  )

  assert.throws(
    () =>
      orderFixSteps([
        { id: 'target', phase: 'repair', run: () => 0 },
        {
          id: 'not-verify',
          phase: 'build',
          run: () => 0,
          verifies: ['target'],
        },
      ]),
    /Invalid repair verification/,
  )
  assert.throws(
    () =>
      orderFixSteps([
        {
          id: 'v-missing',
          phase: 'verify',
          run: () => 0,
          verifies: ['missing'],
        },
      ]),
    /Invalid repair verification/,
  )
  assert.throws(
    () =>
      orderFixSteps([
        { id: 'v1', phase: 'verify', run: () => 0 },
        { id: 'v2', phase: 'verify', run: () => 0, verifies: ['v1'] },
      ]),
    /Invalid repair verification/,
  )

  assert.throws(
    () =>
      orderFixSteps([
        {
          dependsOn: ['missing'],
          id: 'd1',
          phase: 'repair',
          run: () => 0,
        },
      ]),
    /Invalid repair dependency/,
  )
  assert.throws(
    () =>
      orderFixSteps([
        {
          dependsOn: ['self'],
          id: 'self',
          phase: 'repair',
          run: () => 0,
        },
      ]),
    /Invalid repair dependency/,
  )

  assert.throws(
    () =>
      orderFixSteps([
        { dependsOn: ['b'], id: 'a', phase: 'repair', run: () => 0 },
        { dependsOn: ['a'], id: 'b', phase: 'repair', run: () => 0 },
      ]),
    /Cyclic repair dependency/,
  )
})

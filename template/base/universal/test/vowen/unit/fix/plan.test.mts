import path from 'node:path'
import os from 'node:os'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { safeDeleteSync } from '../../../../../../../.vowen/scripts/fs/safe.mts'

import { expect, test } from 'vitest'

import {
  orderFixSteps,
  parseFixContext,
} from '../../../../../../../.vowen/scripts/fix/plan.mts'
import type { FixStep } from '../../../../../../../.vowen/scripts/fix/plan.mts'
import { buildFixSteps } from '../../../../../../../.vowen/scripts/fix/steps.mts'

test('repair ranges remain explicit and cannot be combined with other scopes', () => {
  expect(
    parseFixContext('fix', ['--range=HEAD~1..HEAD'], '/fixture').args,
  ).toEqual(['--range=HEAD~1..HEAD'])
  expect(() =>
    parseFixContext('fix', ['--range=HEAD~1..HEAD', '--all'], '/fixture'),
  ).toThrow()
  expect(() => parseFixContext('fix', ['--range='], '/fixture')).toThrow()
})

test.each(['test', 'cover'] as const)(
  'lane selection preserves explicit %s files',
  domain => {
    const steps = buildFixSteps(
      parseFixContext(
        domain,
        ['test/selected.test.mts', '--lane', 'fast'],
        '/fixture',
      ),
    )
    expect(steps.at(-1)?.command?.args).toEqual([
      `.vowen/scripts/${domain}.mts`,
      'test/selected.test.mts',
      '--lane',
      'fast',
    ])
  },
)

test('check repair verifies exactly the selected file scope', () => {
  const steps = buildFixSteps(
    parseFixContext('check', ['src/selected.mts'], '/fixture'),
  )
  expect(steps.at(-1)?.command?.args).toEqual([
    '.vowen/scripts/check.mts',
    'src/selected.mts',
  ])
})

const fixtureRoot = path.resolve('example-repository')

test.each([
  ['--all', '--staged'],
  ['--js', '--repo'],
  ['--staged', '--modified'],
  ['--unsupported'],
])('rejects contradictory or unknown selectors %j', (...args) => {
  expect(() => parseFixContext('fix', args, fixtureRoot)).toThrow()
})

test('resolves a test lane without treating its value as a file', () => {
  const context = parseFixContext('test', ['--lane', 'fast'], fixtureRoot)
  expect(context.lane).toBe('fast')
  expect(context.files).toEqual([])
})

test.each([['--lane'], ['--lane', 'unknown'], ['--lane=fast', '--lane=slow']])(
  'rejects invalid lane selections %j',
  (...args) => {
    expect(() => parseFixContext('test', args, fixtureRoot)).toThrow()
  },
)

test('rejects explicit files outside the repository', () => {
  expect(() =>
    parseFixContext('lint', ['../outside.mts'], fixtureRoot),
  ).toThrow()
})

test('uses each shared phase once and rejects conflicting duplicate registrations', () => {
  const step: FixStep = { id: 'fixture:repair', phase: 'repair', run: () => 0 }
  expect(orderFixSteps([step, step])).toEqual([step])
  expect(() => orderFixSteps([step, { ...step }])).toThrow()
})

test('orders declared repair dependencies through generation and synchronization', () => {
  const steps: FixStep[] = [
    { id: 'verify', phase: 'verify', dependsOn: ['sync'], run: () => 0 },
    { id: 'sync', phase: 'synchronize', dependsOn: ['generate'], run: () => 0 },
    { id: 'generate', phase: 'generate', dependsOn: ['repair'], run: () => 0 },
    { id: 'repair', phase: 'repair', run: () => 0 },
  ]
  expect(orderFixSteps(steps).map(step => step.id)).toEqual([
    'repair',
    'generate',
    'sync',
    'verify',
  ])
})

test.each([
  {
    steps: [
      { id: 'repair', phase: 'repair', dependsOn: ['unknown'], run: () => 0 },
    ],
  },
  {
    steps: [
      { id: 'repair', phase: 'repair', dependsOn: ['verify'], run: () => 0 },
      { id: 'verify', phase: 'verify', dependsOn: ['repair'], run: () => 0 },
    ],
  },
  {
    steps: [
      { id: 'first', phase: 'repair', dependsOn: ['second'], run: () => 0 },
      { id: 'second', phase: 'repair', dependsOn: ['first'], run: () => 0 },
    ],
  },
] satisfies Array<{ steps: FixStep[] }>)(
  'rejects invalid repair dependencies',
  ({ steps }) => {
    expect(() => orderFixSteps(steps)).toThrow()
  },
)

test('a type repair invokes the existing lint repair and then the compiler', () => {
  const steps = buildFixSteps(
    parseFixContext('types', ['src/example.mts'], fixtureRoot),
  )
  expect(steps.map(step => step.command?.args)).toEqual([
    ['.vowen/scripts/lint.mts', '--fix', 'src/example.mts'],
    ['.vowen/scripts/type.mts'],
  ])
})

test.each(['test', 'cover'] as const)(
  '%s repair never writes an allowance or updates dependencies',
  domain => {
    const steps = buildFixSteps(
      parseFixContext(domain, ['--lane=fast'], fixtureRoot),
    )
    const commands = steps.flatMap(step => step.command?.args ?? [])
    expect(commands.some(arg => /allowance|update|max-ms/.test(arg))).toBe(
      false,
    )
    expect(steps.at(-1)?.command?.args).toEqual([
      `.vowen/scripts/${domain}.mts`,
      '--lane',
      'fast',
    ])
  },
)

test.each([
  ['build', 'build:prepare', 'check:verify'],
  ['format', 'format:repair', 'format:verify'],
  ['lint', 'lint:repair', 'lint:verify'],
] as const)(
  '%s has a real operation and verification phase',
  (domain, repair, verify) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'command-domain-'))
    try {
      writeFileSync(path.join(root, 'package.json'), '{}')
      const steps = buildFixSteps(
        parseFixContext(domain, ['src/example.mts'], root),
      )
      expect(
        steps.some(step => step.id === repair && Boolean(step.command)),
      ).toBe(true)
      expect(
        steps.some(step => step.id === verify && Boolean(step.command)),
      ).toBe(true)
    } finally {
      safeDeleteSync(root)
    }
  },
)

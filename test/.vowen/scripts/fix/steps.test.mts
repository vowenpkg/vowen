import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildFixSteps,
  metadataRepairFiles,
} from '../../../../.vowen/scripts/fix/steps.mts'
import { sharedTemplateBaseAgentsMdPath } from '../../../../.vowen/scripts/paths/util.mts'
import type { FixContext } from '../../../../.vowen/scripts/fix/plan.mts'

function makeContext(overrides: Partial<FixContext> = {}): FixContext {
  return {
    all: false,
    args: [],
    domain: 'fix',
    dryRun: false,
    files: [],
    jsOnly: false,
    noAi: false,
    repoOnly: false,
    root: '/tmp/nonexistent-root',
    scope: 'modified',
    ...overrides,
  }
}

test('metadataRepairFiles returns root and template AGENTS.md paths', () => {
  const root = path.join(os.tmpdir(), 'vowen-steps-root')
  assert.deepEqual(metadataRepairFiles(root), [
    path.join(root, 'AGENTS.md'),
    sharedTemplateBaseAgentsMdPath(root),
  ])
})

test('buildFixSteps builds full umbrella fix pipeline when repo markers exist', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-steps-full-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  mkdirSync(path.join(root, '.github'), { recursive: true })
  mkdirSync(path.join(root, '.claude'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true })
  writeFileSync(path.join(root, 'node_modules', '.bin', 'agentshield'), '')
  writeFileSync(path.join(root, 'package.json'), '{}')

  const steps = buildFixSteps(
    makeContext({
      all: true,
      args: ['--all'],
      domain: 'fix',
      root,
      scope: 'all',
    }),
  )

  assert.deepEqual(
    steps.map(step => step.id),
    [
      'lint:repair',
      'actions:repair',
      'agents:repair',
      'deps:repair',
      'sweep:repair',
      'metadata:repair',
      'lint:assist',
      'build:prepare',
      'check:verify',
    ],
  )

  const byId = new Map(steps.map(step => [step.id, step]))
  assert.deepEqual(byId.get('actions:repair')?.command, {
    args: ['--fix', '.github/'],
    command: 'zizmor',
  })
  assert.deepEqual(byId.get('agents:repair')?.command, {
    args: ['exec', 'agentshield', 'scan', '--fix'],
    command: 'pnpm',
  })
  assert.deepEqual(byId.get('deps:repair')?.command, {
    args: ['.vowen/scripts/doctor.mts', '--fix', '--from-fix'],
    command: 'node',
  })
  assert.deepEqual(byId.get('sweep:repair')?.command, {
    args: ['.vowen/scripts/sweep.mts'],
    command: 'node',
  })
  assert.deepEqual(byId.get('lint:assist')?.command, {
    args: ['.vowen/scripts/ai-lint-fix.mts', '--all'],
    command: 'node',
  })
  assert.deepEqual(byId.get('build:prepare')?.command, {
    args: ['run', 'build'],
    command: 'pnpm',
  })
  assert.deepEqual(byId.get('check:verify')?.verifies, [
    'lint:repair',
    'lint:assist',
  ])
})

test('buildFixSteps respects jsOnly, noAi, and repoOnly flags', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-steps-flags-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  writeFileSync(path.join(root, 'package.json'), '{}')

  const jsOnlySteps = buildFixSteps(
    makeContext({
      all: true,
      domain: 'fix',
      jsOnly: true,
      noAi: true,
      root,
      scope: 'all',
    }),
  )
  assert.deepEqual(
    jsOnlySteps.map(step => step.id),
    ['lint:repair', 'sweep:repair', 'metadata:repair', 'lint:verify'],
  )

  const repoOnlySteps = buildFixSteps(
    makeContext({
      domain: 'fix',
      repoOnly: true,
      root,
    }),
  )
  assert.deepEqual(
    repoOnlySteps.map(step => step.id),
    ['deps:repair', 'metadata:repair', 'build:prepare', 'check:verify'],
  )
  assert.deepEqual(repoOnlySteps.at(-1)?.verifies, [])
})

test('buildFixSteps covers check, format, types, build, test, cover, and lint domains', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-steps-domains-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const checkSteps = buildFixSteps(
    makeContext({
      domain: 'check',
      files: ['src/index.ts'],
      root,
    }),
  )
  assert.deepEqual(
    checkSteps.map(step => step.id),
    ['lint:repair', 'metadata:repair', 'check:verify'],
  )

  const formatSteps = buildFixSteps(
    makeContext({
      domain: 'format',
      files: ['src/a.ts', 'src/b.ts'],
      root,
    }),
  )
  assert.deepEqual(
    formatSteps.map(step => step.id),
    ['format:repair', 'format:verify'],
  )
  assert.deepEqual(formatSteps[1]?.command, {
    args: ['.vowen/scripts/format.mts', '--check', 'src/a.ts', 'src/b.ts'],
    command: 'node',
  })
  assert.deepEqual(formatSteps[1]?.verifies, ['format:repair'])

  const typesSteps = buildFixSteps(
    makeContext({
      domain: 'types',
      files: ['src/a.ts'],
      root,
    }),
  )
  assert.deepEqual(
    typesSteps.map(step => step.id),
    ['lint:repair', 'types:verify'],
  )
  assert.deepEqual(typesSteps[1]?.command, {
    args: ['.vowen/scripts/type.mts'],
    command: 'node',
  })

  const buildWithoutPkg = buildFixSteps(
    makeContext({
      domain: 'build',
      root,
    }),
  )
  assert.deepEqual(
    buildWithoutPkg.map(step => step.id),
    ['check:verify'],
  )

  writeFileSync(path.join(root, 'package.json'), '{}')
  const buildWithPkg = buildFixSteps(
    makeContext({
      domain: 'build',
      root,
    }),
  )
  assert.deepEqual(
    buildWithPkg.map(step => step.id),
    ['build:prepare', 'check:verify'],
  )

  const testSteps = buildFixSteps(
    makeContext({
      domain: 'test',
      files: ['test/a.test.mts'],
      lane: 'fast',
      root,
    }),
  )
  assert.deepEqual(
    testSteps.map(step => step.id),
    ['lint:repair', 'lint:verify', 'test:verify'],
  )
  assert.deepEqual(testSteps[2]?.command, {
    args: ['.vowen/scripts/test.mts', 'test/a.test.mts', '--lane', 'fast'],
    command: 'node',
  })

  const coverSteps = buildFixSteps(
    makeContext({
      all: true,
      domain: 'cover',
      root,
      scope: 'all',
    }),
  )
  assert.deepEqual(
    coverSteps.map(step => step.id),
    ['lint:repair', 'lint:verify', 'cover:verify'],
  )
  assert.deepEqual(coverSteps[2]?.command, {
    args: ['.vowen/scripts/cover.mts', '--all'],
    command: 'node',
  })

  const repoOnlyLintSteps = buildFixSteps(
    makeContext({
      domain: 'lint',
      repoOnly: true,
      root,
    }),
  )
  assert.deepEqual(repoOnlyLintSteps, [])
})

test('metadata:repair step filters target files and returns 0', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-steps-meta-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  writeFileSync(path.join(root, 'AGENTS.md'), '# Agents\n')

  const getMetaStep = (ctx: FixContext) => {
    const step = buildFixSteps(ctx).find(item => item.id === 'metadata:repair')
    assert.ok(step?.run)
    return step
  }

  assert.equal(
    await getMetaStep(makeContext({ all: true, root })).run!(
      makeContext({ all: true, root }),
    ),
    0,
  )
  assert.equal(
    await getMetaStep(makeContext({ repoOnly: true, root })).run!(
      makeContext({ repoOnly: true, root }),
    ),
    0,
  )
  const fileCtx = makeContext({ files: ['AGENTS.md'], root })
  assert.equal(await getMetaStep(fileCtx).run!(fileCtx), 0)

  const otherCtx = makeContext({ files: ['src/other.ts'], root })
  assert.equal(await getMetaStep(otherCtx).run!(otherCtx), 0)
})

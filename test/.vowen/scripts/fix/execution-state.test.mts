import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { completedFixContext } from '../../../../.vowen/scripts/fix/execution-state.mts'
import type {
  FixContext,
  FixStep,
} from '../../../../.vowen/scripts/fix/plan.mts'

function makeContext(root: string): FixContext {
  return {
    all: false,
    args: [],
    domain: 'fix',
    dryRun: false,
    files: ['b.ts', 'a.ts'],
    jsOnly: false,
    noAi: false,
    ownedFileHashes: {},
    ownedFiles: [],
    repoOnly: false,
    root,
    scope: 'modified',
  }
}

test('completedFixContext returns original context untouched on non-zero exit', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-state-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(path.join(dir, 'a.ts'), 'after\n')

  const context = makeContext(dir)
  const before = new Map<string, string | undefined>([['a.ts', 'stale']])
  const generatedArtifacts: string[] = []
  const ownedFiles = new Set<string>()
  const ownedFileHashes = new Map<string, string>()
  const step: FixStep = {
    id: 'lint:repair',
    outputs: ['dist/out.js'],
    phase: 'repair',
    run: () => 1,
  }

  const next = completedFixContext(
    context,
    before,
    generatedArtifacts,
    ownedFiles,
    ownedFileHashes,
    1,
    step,
  )

  assert.equal(next, context)
  assert.deepEqual(generatedArtifacts, [])
  assert.equal(ownedFiles.size, 0)
  assert.equal(ownedFileHashes.size, 0)
})

test('completedFixContext records outputs, changed writes, and sorted ownership', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-state-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(path.join(dir, 'z.ts'), 'new-content\n')
  writeFileSync(path.join(dir, 'a.ts'), 'created-content\n')

  const context = makeContext(dir)
  const before = new Map<string, string | undefined>([
    ['z.ts', 'old-hash'],
    ['a.ts', undefined],
    ['removed.ts', 'had-hash'],
  ])
  const generatedArtifacts: string[] = ['existing.js']
  const ownedFiles = new Set<string>(['m.ts'])
  const ownedFileHashes = new Map<string, string>([['m.ts', 'm-hash']])
  const step: FixStep = {
    id: 'format:repair',
    outputs: ['out/a.js', 'out/b.js'],
    phase: 'repair',
    run: () => 0,
  }

  const next = completedFixContext(
    context,
    before,
    generatedArtifacts,
    ownedFiles,
    ownedFileHashes,
    0,
    step,
  )

  assert.deepEqual(generatedArtifacts, ['existing.js', 'out/a.js', 'out/b.js'])
  assert.deepEqual(next.ownedFiles, ['a.ts', 'm.ts', 'removed.ts', 'z.ts'])
  assert.deepEqual(Object.keys(next.ownedFileHashes ?? {}), [
    'a.ts',
    'm.ts',
    'removed.ts',
    'z.ts',
  ])
  assert.equal(next.ownedFileHashes?.['removed.ts'], 'missing')
  assert.equal(next.ownedFileHashes?.['m.ts'], 'm-hash')
  assert.equal(typeof next.ownedFileHashes?.['a.ts'], 'string')
  assert.equal(typeof next.ownedFileHashes?.['z.ts'], 'string')
})

test('completedFixContext handles steps without outputs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-state-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const context = makeContext(dir)
  const generatedArtifacts: string[] = []
  const next = completedFixContext(
    context,
    new Map(),
    generatedArtifacts,
    new Set(),
    new Map(),
    0,
    { id: 'lint:repair', phase: 'repair', run: () => 0 },
  )

  assert.deepEqual(generatedArtifacts, [])
  assert.deepEqual(next.ownedFiles, [])
  assert.deepEqual(next.ownedFileHashes, {})
})

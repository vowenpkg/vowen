import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  changedFixWrites,
  changedOwnedFixFile,
  prepareBaseFixWrites,
  snapshotFixWrites,
} from '../../../../.vowen/scripts/fix/ownership.mts'
import type {
  FixContext,
  FixStep,
} from '../../../../.vowen/scripts/fix/plan.mts'

function makeContext(
  root: string,
  overrides: Partial<FixContext> = {},
): FixContext {
  return {
    all: false,
    args: [],
    domain: 'fix',
    dryRun: false,
    files: [],
    jsOnly: false,
    noAi: false,
    ownedFileHashes: {},
    ownedFiles: [],
    repoOnly: false,
    root,
    scope: 'modified',
    ...overrides,
  }
}

test('prepareBaseFixWrites returns shallow copy on dryRun or without repair steps', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ownership-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const steps: FixStep[] = [
    { id: 'format:repair', phase: 'repair', run: () => 0 },
  ]
  const dry = await prepareBaseFixWrites(
    makeContext(dir, { dryRun: true }),
    steps,
  )
  assert.deepEqual(dry, steps)
  assert.notEqual(dry, steps)

  const verifyOnly: FixStep[] = [
    { id: 'lint:verify', phase: 'verify', run: () => 0 },
  ]
  const noRepair = await prepareBaseFixWrites(makeContext(dir), verifyOnly)
  assert.deepEqual(noRepair, verifyOnly)
  assert.notEqual(noRepair, verifyOnly)
})

test('prepareBaseFixWrites filters mirrors and never-gated paths across scoped and full runs', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ownership-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  mkdirSync(path.join(dir, '.vowen/scripts'), { recursive: true })
  mkdirSync(path.join(dir, 'tmp'), { recursive: true })
  mkdirSync(path.join(dir, 'template/base/universal'), { recursive: true })
  writeFileSync(path.join(dir, 'src/app.ts'), 'export const a = 1\n')
  writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n')
  writeFileSync(path.join(dir, 'template/base/universal/AGENTS.md'), '# Base\n')
  writeFileSync(path.join(dir, '.vowen/scripts/x.mts'), '// mirror\n')
  writeFileSync(path.join(dir, 'tmp/scratch.ts'), '// scratch\n')

  const steps: FixStep[] = [
    { id: 'format:repair', phase: 'repair', run: () => 0 },
    { id: 'lint:repair', phase: 'repair', run: () => 0, writes: ['keep.ts'] },
    { id: 'metadata:repair', phase: 'repair', run: () => 0 },
    { id: 'lint:verify', phase: 'verify', run: () => 0 },
  ]

  const allPrepared = await prepareBaseFixWrites(
    makeContext(dir, { all: true }),
    steps,
  )
  assert.deepEqual(allPrepared[0]?.writes?.toSorted(), [
    'AGENTS.md',
    'src/app.ts',
    'template/base/universal/AGENTS.md',
  ])
  assert.deepEqual(allPrepared[1]?.writes, ['keep.ts'])
  assert.deepEqual(allPrepared[2]?.writes?.toSorted(), [
    'AGENTS.md',
    'template/base/universal/AGENTS.md',
  ])
  assert.equal(allPrepared[3]?.writes, undefined)

  const scopedPrepared = await prepareBaseFixWrites(
    makeContext(dir, {
      files: ['src/app.ts', '.mcp.json', 'dist/out.d.ts'],
    }),
    [{ id: 'metadata:repair', phase: 'repair', run: () => 0 }],
  )
  assert.equal(scopedPrepared[0]?.writes, undefined)

  const repoOnlyPrepared = await prepareBaseFixWrites(
    makeContext(dir, { repoOnly: true }),
    [{ id: 'format:repair', phase: 'repair', run: () => 0 }],
  )
  assert.ok(repoOnlyPrepared[0]?.writes?.includes('src/app.ts'))
})

test('snapshotFixWrites, changedFixWrites, and changedOwnedFixFile detect changes, deletions, creations, and symlinks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ownership-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(path.join(dir, 'same.ts'), 'same\n')
  writeFileSync(path.join(dir, 'edit.ts'), 'before\n')
  writeFileSync(path.join(dir, 'gone.ts'), 'bye\n')
  writeFileSync(path.join(dir, 'target.ts'), 'sym\n')
  symlinkSync(path.join(dir, 'target.ts'), path.join(dir, 'link.ts'))

  const context = makeContext(dir)
  assert.equal(
    snapshotFixWrites(
      context,
      { id: 'empty', phase: 'repair', run: () => 0 },
      new Set(),
    ).size,
    0,
  )

  const before = snapshotFixWrites(
    context,
    {
      id: 'format:repair',
      phase: 'repair',
      run: () => 0,
      writes: [
        'same.ts',
        'edit.ts',
        'gone.ts',
        'new.ts',
        'still-missing.ts',
        'dirty.ts',
        'link.ts',
      ],
    },
    new Set(['dirty.ts']),
  )
  assert.equal(before.has('dirty.ts'), false)
  assert.equal(before.get('new.ts'), undefined)
  assert.equal(typeof before.get('link.ts'), 'string')

  writeFileSync(path.join(dir, 'edit.ts'), 'after\n')
  rmSync(path.join(dir, 'gone.ts'))
  writeFileSync(path.join(dir, 'new.ts'), 'created\n')
  chmodSync(path.join(dir, 'same.ts'), 0o755)

  const changed = changedFixWrites(context, before)
  assert.equal(changed.has('still-missing.ts'), false)
  assert.equal(changed.has('link.ts'), false)
  assert.equal(changed.get('gone.ts'), 'missing')
  assert.equal(typeof changed.get('edit.ts'), 'string')
  assert.equal(typeof changed.get('new.ts'), 'string')
  assert.equal(typeof changed.get('same.ts'), 'string')

  assert.equal(
    changedOwnedFixFile(makeContext(dir, { ownedFileHashes: undefined })),
    undefined,
  )
  assert.equal(
    changedOwnedFixFile(
      makeContext(dir, {
        ownedFileHashes: {
          'link.ts': before.get('link.ts')!,
          'still-missing.ts': 'missing',
        },
      }),
    ),
    undefined,
  )
  assert.equal(
    changedOwnedFixFile(
      makeContext(dir, {
        ownedFileHashes: {
          'new.ts': 'missing',
        },
      }),
    ),
    'new.ts',
  )
  assert.equal(
    changedOwnedFixFile(
      makeContext(dir, {
        ownedFileHashes: {
          'edit.ts': before.get('edit.ts')!,
        },
      }),
    ),
    'edit.ts',
  )
})

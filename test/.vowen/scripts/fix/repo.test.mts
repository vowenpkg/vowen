import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { FixContext } from '../../../../.vowen/scripts/fix/plan.mts'
import {
  collectRepoFixMissingHandlers,
  loadRepoFixPreview,
  loadRepoFixSteps,
  readRepoFixPreview,
  repoFixEntry,
  type RepoFixRegistration,
} from '../../../../.vowen/scripts/fix/repo.mts'

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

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
    repoOnly: false,
    root,
    scope: 'explicit',
    ...overrides,
  }
}

function writeRepoEntry(root: string, content: string): string {
  const entry = repoFixEntry(root)
  mkdirSync(path.dirname(entry), { recursive: true })
  writeFileSync(entry, content, 'utf8')
  return entry
}

test('repoFixEntry returns scripts/repo/fix/index.mts under root', () => {
  assert.equal(
    repoFixEntry('/tmp/example-repo'),
    path.join('/tmp/example-repo', 'scripts', 'repo', 'fix', 'index.mts'),
  )
})

test('readRepoFixPreview handles empty, valid, syntax errors, and invalid metadata', () => {
  assert.deepEqual(readRepoFixPreview('export const other = 1\n'), [])

  const valid = readRepoFixPreview(`
    export const fixPreview = [
      {
        id: 'repo:one',
        phase: 'generate',
        selector: 'one',
        files: ['src/**/*.mts'],
        dependsOn: ['repo:dep'],
        outputs: ['dist/out.txt'],
      },
      {
        id: 'repo:two',
        phase: 'verify',
        selector: 'two',
      },
    ]
  `)
  assert.equal(valid.length, 2)
  assert.equal(valid[0]!.id, 'repo:one')
  assert.equal(valid[1]!.id, 'repo:two')

  assert.throws(
    () => readRepoFixPreview('export const fixPreview = ['),
    /Saw invalid TypeScript/,
  )

  const invalidSamples = [
    'export const fixPreview = "not-an-array"',
    'export const fixPreview = [null]',
    'export const fixPreview = [{ id: 123, phase: "generate", selector: "x" }]',
    'export const fixPreview = [{ id: "repo:a", phase: "bogus", selector: "x" }]',
    'export const fixPreview = [{ id: "repo:a", phase: "generate", selector: 42 }]',
    'export const fixPreview = [{ id: "repo:a", phase: "generate", selector: "x", files: ["/abs/file.ts"] }]',
    'export const fixPreview = [{ id: "repo:a", phase: "generate", selector: "x", files: ["../escape.ts"] }]',
    'export const fixPreview = [{ id: "repo:a", phase: "generate", selector: "x", files: [""] }]',
    'export const fixPreview = [{ id: "repo:a", phase: "generate", selector: "x", dependsOn: [""] }]',
    'export const fixPreview = [{ id: "repo:a", phase: "generate", selector: "x", outputs: ["../out.txt"] }]',
  ]
  for (const sample of invalidSamples) {
    assert.throws(
      () => readRepoFixPreview(sample),
      /Saw invalid preview metadata/,
    )
  }
})

test('loadRepoFixPreview returns empty when entry is missing', async t => {
  const root = makeTempDir(t, 'vowen-repo-preview-missing-')
  assert.deepEqual(await loadRepoFixPreview(makeContext(root)), [])
})

test('loadRepoFixPreview filters candidates, resolves dependencies, and supports all=true', async t => {
  const root = makeTempDir(t, 'vowen-repo-preview-')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules/pkg'), { recursive: true })
  mkdirSync(path.join(root, '.vowen/scripts'), { recursive: true })
  writeFileSync(path.join(root, 'src/app.mts'), 'export const a = 1\n', 'utf8')
  writeFileSync(
    path.join(root, 'src/types.d.ts'),
    'export type T = number\n',
    'utf8',
  )
  writeFileSync(path.join(root, 'node_modules/pkg/index.mts'), '', 'utf8')
  writeFileSync(path.join(root, '.vowen/scripts/mirror.mts'), '', 'utf8')
  writeFileSync(path.join(root, 'existing.out'), 'ok\n', 'utf8')

  writeRepoEntry(
    root,
    `
      export const fixPreview = [
        {
          id: 'repo:base',
          phase: 'repair',
          selector: 'base',
          files: ['never-matches/*.mts'],
          outputs: ['existing.out'],
        },
        {
          id: 'repo:mid',
          phase: 'generate',
          selector: 'mid',
          files: ['src/**/*.mts'],
          dependsOn: ['repo:base', 'repo:missing-dep'],
          outputs: ['generated/out.txt'],
        },
        {
          id: 'repo:duplicate-dep',
          phase: 'build',
          selector: 'dup',
          dependsOn: ['repo:base', 'repo:mid'],
          outputs: ['missing.out'],
        },
        {
          id: 'repo:skipped',
          phase: 'verify',
          selector: 'skip',
          files: ['other/**/*.mts'],
          outputs: ['existing.out'],
        },
      ]
    `,
  )

  const explicitSteps = await loadRepoFixPreview(
    makeContext(root, {
      all: false,
      files: [
        'src/app.mts',
        'src/types.d.ts',
        'node_modules/pkg/index.mts',
        '.vowen/scripts/mirror.mts',
      ],
    }),
  )
  assert.deepEqual(
    explicitSteps.map(s => s.id),
    ['repo:base', 'repo:mid', 'repo:duplicate-dep'],
  )
  assert.equal(explicitSteps[0]!.run!(makeContext(root)), 0)
  assert.deepEqual(explicitSteps[1]!.dependsOn, [
    'repo:base',
    'repo:missing-dep',
  ])
  assert.deepEqual(explicitSteps[1]!.outputs, ['generated/out.txt'])

  const allSteps = await loadRepoFixPreview(makeContext(root, { all: true }))
  assert.deepEqual(
    allSteps.map(s => s.id),
    ['repo:base', 'repo:mid', 'repo:duplicate-dep'],
  )
})

test('loadRepoFixSteps handles dryRun, missing entry, escaping symlink, and invalid registration', async t => {
  const root = makeTempDir(t, 'vowen-repo-steps-errors-')
  assert.deepEqual(await loadRepoFixSteps(makeContext(root)), [])

  writeRepoEntry(root, 'export const fixSteps = []\n')
  assert.deepEqual(
    await loadRepoFixSteps(makeContext(root, { dryRun: true })),
    [],
  )

  const invalidRegistrations: unknown[] = [
    null,
    {},
    { fixSteps: 'bad' },
    { fixSteps: [], missingHandlers: 'not-a-fn' },
    { fixSteps: [null] },
    {
      fixSteps: [
        { id: 'bad:id', phase: 'repair', files: ['src/*.mts'], run: () => 0 },
      ],
    },
    {
      fixSteps: [
        { id: 'repo:', phase: 'repair', files: ['src/*.mts'], run: () => 0 },
      ],
    },
    {
      fixSteps: [
        {
          id: 'repo:bad-phase',
          phase: 'unknown',
          files: ['src/*.mts'],
          run: () => 0,
        },
      ],
    },
    {
      fixSteps: [
        {
          id: 'repo:no-run',
          phase: 'repair',
          files: ['src/*.mts'],
          run: 'nope',
        },
      ],
    },
    {
      fixSteps: [
        { id: 'repo:empty-files', phase: 'repair', files: [], run: () => 0 },
      ],
    },
    {
      fixSteps: [
        {
          id: 'repo:bad-output',
          phase: 'repair',
          files: ['src/*.mts'],
          outputs: ['/abs/out'],
          run: () => 0,
        },
      ],
    },
    {
      fixSteps: [
        {
          id: 'repo:bad-prepare',
          phase: 'repair',
          files: ['src/*.mts'],
          prepareWrites: 123,
          run: () => 0,
        },
      ],
    },
    {
      fixSteps: [
        {
          id: 'repo:bad-selector',
          phase: 'repair',
          files: ['src/*.mts'],
          selector: 123,
          run: () => 0,
        },
      ],
    },
    {
      fixSteps: [
        {
          id: 'repo:bad-verifies',
          phase: 'repair',
          files: ['src/*.mts'],
          verifies: ['not-repo-prefixed'],
          run: () => 0,
        },
      ],
    },
  ]

  for (const invalid of invalidRegistrations) {
    await assert.rejects(
      () => loadRepoFixSteps(makeContext(root), { load: async () => invalid }),
      /Repository repair registration is invalid/,
    )
  }

  // Symlink escaping checkout
  const outsideDir = makeTempDir(t, 'vowen-outside-')
  const outsideFile = path.join(outsideDir, 'outside.mts')
  writeFileSync(outsideFile, 'export const fixSteps = []\n', 'utf8')

  const symlinkRoot = makeTempDir(t, 'vowen-symlink-root-')
  const entry = repoFixEntry(symlinkRoot)
  mkdirSync(path.dirname(entry), { recursive: true })
  symlinkSync(outsideFile, entry)

  await assert.rejects(
    () => loadRepoFixSteps(makeContext(symlinkRoot)),
    /Repository repair entry escapes its checkout/,
  )
})

test('loadRepoFixSteps loads real module, resolves steps, dependencies, writes, prepareWrites, and run', async t => {
  const root = makeTempDir(t, 'vowen-repo-real-import-')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  writeFileSync(
    path.join(root, 'src/one.mts'),
    'export const one = 1\n',
    'utf8',
  )
  writeFileSync(path.join(root, 'src/two.txt'), 'two\n', 'utf8')
  writeFileSync(path.join(root, 'present.out'), 'ok\n', 'utf8')

  writeRepoEntry(
    root,
    `
      export const fixSteps = [
        {
          id: 'repo:dep',
          phase: 'repair',
          files: ['none/*.mts'],
          outputs: ['present.out'],
          run: ctx => ctx.files.length,
        },
        {
          id: 'repo:main',
          phase: 'generate',
          files: ['src/**/*.mts', 'src/**/*.txt'],
          writes: ['src/**/*.mts'],
          dependsOn: ['repo:dep', 'repo:nonexistent'],
          outputs: ['missing.out'],
          missingHandler: {
            checkId: 'c1',
            locations: ['src/one.mts'],
            reason: 'r',
            suggestedHandler: 'h',
          },
          prepareWrites: ctx => ctx.files,
          run: ctx => ctx.files.length,
        },
        {
          id: 'repo:repo-only-prep',
          phase: 'synchronize',
          files: ['unmatched/*.mts'],
          dependsOn: ['repo:dep'],
          outputs: ['present.out'],
          prepareWrites: () => ['extra.txt'],
          run: () => 42,
        },
        {
          id: 'repo:inactive',
          phase: 'verify',
          files: ['unmatched/*.mts'],
          outputs: ['present.out'],
          run: () => 99,
        },
      ]
    `,
  )

  const ctx = makeContext(root, { all: true, repoOnly: true })
  const steps = await loadRepoFixSteps(ctx)

  assert.deepEqual(
    steps.map(s => s.id),
    ['repo:dep', 'repo:main', 'repo:repo-only-prep'],
  )

  const mainStep = steps[1]!
  assert.deepEqual(mainStep.dependsOn, ['repo:dep', 'repo:nonexistent'])
  assert.deepEqual(mainStep.outputs, ['missing.out'])
  assert.deepEqual(mainStep.writes, ['src/one.mts'])
  assert.equal(mainStep.missingHandler?.checkId, 'c1')
  assert.deepEqual(await mainStep.prepareWrites!(ctx), [
    'src/one.mts',
    'src/two.txt',
  ])
  assert.equal(await mainStep.run!(ctx), 2)

  // Verify custom collect and explicit files without repoOnly
  const registration: RepoFixRegistration = {
    fixSteps: [
      {
        files: ['src/**/*.mts'],
        id: 'repo:custom',
        phase: 'repair',
        run: c => c.files.length,
      },
    ],
  }
  const explicitSteps = await loadRepoFixSteps(
    makeContext(root, {
      all: false,
      files: ['src/one.mts', 'src/ignored.d.ts', '.DS_Store'],
    }),
    {
      collect: async () => ['src/one.mts'],
      load: async () => registration,
    },
  )
  assert.equal(explicitSteps.length, 1)
  assert.equal('writes' in explicitSteps[0]!, false)
  assert.equal(await explicitSteps[0]!.run!(ctx), 1)
})

test('collectRepoFixMissingHandlers handles absent registration, optional handler fn, valid handlers, and invalid handlers', async t => {
  const root = makeTempDir(t, 'vowen-repo-handlers-')
  assert.deepEqual(await collectRepoFixMissingHandlers(makeContext(root)), [])

  writeRepoEntry(root, 'export const fixSteps = []\n')

  assert.deepEqual(
    await collectRepoFixMissingHandlers(makeContext(root), {
      load: async () => ({ fixSteps: [] }),
    }),
    [],
  )

  const validHandler = {
    checkId: 'check-1',
    locations: ['src/a.mts:1'],
    reason: 'Needs repair',
    suggestedHandler: 'scripts/repo/fix/a.mts',
  }
  const found = await collectRepoFixMissingHandlers(makeContext(root), {
    load: async () => ({
      fixSteps: [],
      missingHandlers: async () => [validHandler],
    }),
  })
  assert.deepEqual(found, [validHandler])

  const invalidHandlers: unknown[] = [
    null,
    {
      checkId: '',
      locations: ['a'],
      reason: 'r',
      suggestedHandler: 'h',
    },
    {
      checkId: 'c',
      locations: [123],
      reason: 'r',
      suggestedHandler: 'h',
    },
    {
      checkId: 'c',
      locations: ['a'],
      reason: '',
      suggestedHandler: 'h',
    },
    {
      checkId: 'c',
      locations: ['a'],
      reason: 'r',
      suggestedHandler: '',
    },
  ]

  for (const bad of invalidHandlers) {
    await assert.rejects(
      () =>
        collectRepoFixMissingHandlers(makeContext(root), {
          load: async () => ({
            fixSteps: [],
            missingHandlers: () => [bad],
          }),
        }),
      /Repository repair finding is invalid/,
    )
  }
})

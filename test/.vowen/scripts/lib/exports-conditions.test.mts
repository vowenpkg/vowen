import assert from 'node:assert/strict'
import test from 'node:test'

import {
  collectTypesProblems,
  collectTypesTargets,
  DTS_TARGET_RE,
  exportEntriesOf,
  resolveSourcePath,
  resolveTypesPath,
  RUNTIME_TARGET_RE,
} from '../../../../.vowen/scripts/lib/exports-conditions.mts'

test('regexes match runtime JS and TypeScript declaration extensions', () => {
  assert.equal(RUNTIME_TARGET_RE.test('./dist/index.js'), true)
  assert.equal(RUNTIME_TARGET_RE.test('./dist/index.mjs'), true)
  assert.equal(RUNTIME_TARGET_RE.test('./dist/index.cjs'), true)
  assert.equal(RUNTIME_TARGET_RE.test('./dist/index.d.ts'), false)
  assert.equal(RUNTIME_TARGET_RE.test('./package.json'), false)

  assert.equal(DTS_TARGET_RE.test('./dist/index.d.ts'), true)
  assert.equal(DTS_TARGET_RE.test('./dist/index.d.mts'), true)
  assert.equal(DTS_TARGET_RE.test('./dist/index.d.cts'), true)
  assert.equal(DTS_TARGET_RE.test('./dist/index.ts'), false)
  assert.equal(DTS_TARGET_RE.test('./dist/index.mjs'), false)
})

test('resolveSourcePath resolves matching .ts/.mts/.cts twin in srcFiles', () => {
  const srcFiles = new Set(['index.ts', 'sub/mod.mts', 'cjs/entry.cts'])

  assert.equal(
    resolveSourcePath('dist/index.js', 'dist', srcFiles),
    './src/index.ts',
  )
  assert.equal(
    resolveSourcePath('dist/sub/mod.mjs', 'dist', srcFiles),
    './src/sub/mod.mts',
  )
  assert.equal(
    resolveSourcePath('dist/cjs/entry.cjs', 'dist', srcFiles),
    './src/cjs/entry.cts',
  )
  assert.equal(
    resolveSourcePath('dist/index.d.ts', 'dist', srcFiles),
    './src/index.ts',
  )
  assert.equal(
    resolveSourcePath('dist/sub/mod.d.mts', 'dist', srcFiles),
    './src/sub/mod.mts',
  )
  assert.equal(
    resolveSourcePath('dist/cjs/entry.d.cts', 'dist', srcFiles),
    './src/cjs/entry.cts',
  )
})

test('resolveSourcePath returns undefined for missing outDir, outside outDir, or no source twin', () => {
  const srcFiles = new Set(['index.ts'])

  assert.equal(resolveSourcePath('dist/index.js', '', srcFiles), undefined)
  assert.equal(resolveSourcePath('lib/index.js', 'dist', srcFiles), undefined)
  assert.equal(resolveSourcePath('dist/other.js', 'dist', srcFiles), undefined)
})

test('exportEntriesOf normalizes string, subpath map, bare conditions, and non-objects', () => {
  assert.deepEqual(exportEntriesOf('./dist/index.js'), [
    ['.', './dist/index.js'],
  ])
  assert.deepEqual(exportEntriesOf(null), [])
  assert.deepEqual(exportEntriesOf(undefined), [])
  assert.deepEqual(exportEntriesOf(42), [])
  assert.deepEqual(exportEntriesOf({}), [])

  const bareConditions = {
    types: './dist/index.d.mts',
    default: './dist/index.mjs',
  }
  assert.deepEqual(exportEntriesOf(bareConditions), [['.', bareConditions]])

  const subpathMap = {
    '.': { types: './dist/index.d.mts', import: './dist/index.mjs' },
    './utils': './dist/utils.mjs',
  }
  assert.deepEqual(exportEntriesOf(subpathMap), [
    ['.', subpathMap['.']],
    ['./utils', './dist/utils.mjs'],
  ])
})

test('collectTypesProblems flags bare runtime string targets and ignores non-runtime targets', () => {
  const problems = collectTypesProblems('.', './dist/index.mjs')
  assert.equal(problems.length, 1)
  assert.match(problems[0]!.detail, /TS7016/)

  assert.deepEqual(collectTypesProblems('./package.json', './package.json'), [])
  assert.deepEqual(collectTypesProblems('./types', './dist/index.d.ts'), [])
  assert.deepEqual(collectTypesProblems('.', null), [])
  assert.deepEqual(collectTypesProblems('.', 123), [])
})

test('collectTypesProblems validates condition ordering, non-declaration types, and nested levels', () => {
  assert.deepEqual(
    collectTypesProblems('.', {
      types: './dist/index.d.mts',
      import: './dist/index.mjs',
      default: './dist/index.js',
    }),
    [],
  )

  const missingTypes = collectTypesProblems('./foo', {
    import: './dist/foo.mjs',
    require: './dist/foo.cjs',
  })
  assert.equal(missingTypes.length, 1)
  assert.match(missingTypes[0]!.detail, /via "import" with no "types"/)

  const trailingTypes = collectTypesProblems('./bar', {
    default: './dist/bar.js',
    types: './dist/bar.d.ts',
  })
  assert.equal(trailingTypes.length, 1)
  assert.match(trailingTypes[0]!.detail, /orders "types" AFTER "default"/)

  const badTypesTarget = collectTypesProblems('./baz', {
    types: './dist/baz.ts',
    default: './dist/baz.js',
  })
  assert.equal(badTypesTarget.length, 1)
  assert.match(badTypesTarget[0]!.detail, /not a declaration file/)

  // Ancestor `types` ahead of nested branch satisfies nested runtime conditions.
  assert.deepEqual(
    collectTypesProblems('.', {
      types: './dist/index.d.mts',
      node: {
        import: './dist/index.mjs',
        require: './dist/index.cjs',
      },
    }),
    [],
  )

  // Nested branch without ancestor `types` and without own `types` fails.
  const nestedMissing = collectTypesProblems('./nested', {
    node: {
      import: './dist/nested.mjs',
    },
    types: './dist/nested.d.mts',
  })
  assert.equal(nestedMissing.length, 1)
  assert.match(nestedMissing[0]!.detail, /via "import" with no "types"/)

  // Non-runtime targets and non-runtime conditions do not trigger runtime errors.
  assert.deepEqual(
    collectTypesProblems('./data', {
      source: './src/data.ts',
      default: './dist/data.json',
      extra: null,
    }),
    [],
  )
})

test('collectTypesTargets gathers top-level and nested types targets', () => {
  assert.deepEqual([...collectTypesTargets(null)], [])
  assert.deepEqual([...collectTypesTargets('./dist/index.js')], [])

  const targets = collectTypesTargets({
    types: './dist/index.d.ts',
    import: {
      types: './dist/index.d.mts',
      default: './dist/index.mjs',
    },
    require: {
      types: './dist/index.d.cts',
      default: './dist/index.cjs',
    },
    empty: null,
  })
  assert.deepEqual(
    [...targets],
    ['./dist/index.d.ts', './dist/index.d.mts', './dist/index.d.cts'],
  )

  const existing = new Set(['./existing.d.ts'])
  const returned = collectTypesTargets(
    {
      types: { import: './dist/a.d.mts' },
      nested: { types: './dist/b.d.mts' },
    },
    existing,
  )
  assert.equal(returned, existing)
  assert.deepEqual([...existing], ['./existing.d.ts', './dist/b.d.mts'])
})

test('resolveTypesPath resolves declaration twins and skips non-runtime files', () => {
  const declFiles = new Set(['dist/a.d.ts', 'dist/b.d.mts', 'dist/c.d.cts'])

  assert.equal(resolveTypesPath('dist/a.js', declFiles), './dist/a.d.ts')
  assert.equal(resolveTypesPath('dist/b.mjs', declFiles), './dist/b.d.mts')
  assert.equal(resolveTypesPath('dist/c.cjs', declFiles), './dist/c.d.cts')
  assert.equal(resolveTypesPath('dist/missing.js', declFiles), undefined)
  assert.equal(resolveTypesPath('dist/a.d.ts', declFiles), undefined)
  assert.equal(resolveTypesPath('package.json', declFiles), undefined)
  assert.equal(resolveTypesPath('README.md', declFiles), undefined)
})

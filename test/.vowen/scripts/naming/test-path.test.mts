import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  classifyTestPath,
  expectedTestPath,
  normalizeTestSourcePath,
  summarizeTestPaths,
  testSubjectSource,
  type TestPathClassification,
  type TestPathTier,
} from '../../../../.vowen/scripts/naming/test-path.mts'

describe('summarizeTestPaths', () => {
  test('summarizes empty and mixed classification lists', () => {
    assert.deepEqual(summarizeTestPaths([]), {
      total: 0,
      applicable: 0,
      outsideScope: 0,
      conforming: 0,
      move: 0,
      ambiguous: 0,
      unresolved: 0,
    })

    const base = {
      testPath: 'test/repo/unit/a.test.mts',
      sources: ['src/a.mts'],
      expectedPaths: ['test/repo/unit/a.test.mts'],
    }
    const items: TestPathClassification[] = [
      {
        ...base,
        kind: 'unresolved',
        reason: 'no-subject-source',
        subjectSources: [],
      },
      {
        ...base,
        kind: 'conforming',
        reason: 'path-matches-source',
        subjectSources: ['src/a.mts'],
      },
      {
        ...base,
        kind: 'move',
        reason: 'path-differs-from-source',
        subjectSources: ['src/a.mts'],
      },
      {
        ...base,
        kind: 'ambiguous',
        reason: 'multiple-script-subjects',
        subjectSources: ['src/a.mts'],
      },
      {
        ...base,
        kind: 'unresolved',
        reason: 'unsupported-test-path',
        subjectSources: ['src/a.mts'],
      },
    ]
    assert.deepEqual(summarizeTestPaths(items), {
      total: 5,
      applicable: 4,
      outsideScope: 1,
      conforming: 1,
      move: 1,
      ambiguous: 1,
      unresolved: 1,
    })
  })
})

describe('normalizeTestSourcePath', () => {
  test('strips template prefixes and normalizes paths', () => {
    assert.equal(
      normalizeTestSourcePath('template/base/universal/src/a.mts'),
      'src/a.mts',
    )
    assert.equal(
      normalizeTestSourcePath(
        'template/generated/universal/scripts/vowen/b.ts',
      ),
      'scripts/vowen/b.ts',
    )
    assert.equal(
      normalizeTestSourcePath(
        'template/preset/conditional/cargo/scripts/repo/c.js',
      ),
      'scripts/repo/c.js',
    )
    assert.equal(
      normalizeTestSourcePath('src\\vowen\\./util.mts'),
      'src/vowen/util.mts',
    )
  })
})

describe('testSubjectSource', () => {
  test('extracts owner, normalized path, and relative stem for valid sources', () => {
    assert.deepEqual(testSubjectSource('src/index.ts'), {
      owner: 'repo',
      path: 'src/index.ts',
      relativeStem: 'index',
    })
    assert.deepEqual(
      testSubjectSource(
        'template/base/conditional/cargo/scripts/vowen/check/run.mts',
      ),
      {
        owner: 'vowen',
        path: 'scripts/vowen/check/run.mts',
        relativeStem: 'check/run',
      },
    )
    assert.deepEqual(testSubjectSource('scripts/repo/tools/build.cjs'), {
      owner: 'repo',
      path: 'scripts/repo/tools/build.cjs',
      relativeStem: 'tools/build',
    })
  })

  test('returns undefined for dot segments, non-subject roots, and non-source files', () => {
    for (const invalid of [
      '.',
      '..',
      '../src/a.ts',
      'lib/a.ts',
      'scripts/other/a.ts',
      'src/',
      'scripts/vowen/',
      'src/config.json',
      'scripts/repo/README.md',
    ]) {
      assert.equal(testSubjectSource(invalid), undefined)
    }
  })
})

describe('expectedTestPath', () => {
  test('renders expected paths with defaults and custom behavior/suffix', () => {
    assert.equal(
      expectedTestPath({ source: 'src/vowen/cli.mts', tier: 'unit' }),
      'test/repo/unit/vowen/cli.test.mts',
    )
    assert.equal(
      expectedTestPath({
        source: 'scripts/vowen/check/lint.mts',
        tier: 'integration',
        behavior: 'errors-2',
        suffix: '.spec.ts',
      }),
      'test/vowen/integration/check/lint-errors-2.spec.ts',
    )
    assert.equal(
      expectedTestPath({
        source: 'scripts/repo/app.jsx',
        tier: 'e2e',
        behavior: '',
        suffix: '.test.jsx',
      }),
      'test/repo/e2e/app.test.jsx',
    )
  })

  test('returns undefined for invalid source, tier, behavior, or suffix', () => {
    assert.equal(
      expectedTestPath({ source: 'lib/app.ts', tier: 'unit' }),
      undefined,
    )
    assert.equal(
      expectedTestPath({
        source: 'src/app.ts',
        tier: 'smoke' as TestPathTier,
      }),
      undefined,
    )
    assert.equal(
      expectedTestPath({
        source: 'src/app.ts',
        tier: 'unit',
        behavior: '-bad',
      }),
      undefined,
    )
    assert.equal(
      expectedTestPath({
        source: 'src/app.ts',
        tier: 'unit',
        behavior: 'bad_name',
      }),
      undefined,
    )
    assert.equal(
      expectedTestPath({
        source: 'src/app.ts',
        tier: 'unit',
        suffix: '.mts',
      }),
      undefined,
    )
  })
})

describe('classifyTestPath', () => {
  test('reports unresolved for unsupported test paths or no subject sources', () => {
    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/other/unit/a.test.mts',
        sources: ['src/a.mts'],
      }),
      {
        kind: 'unresolved',
        reason: 'unsupported-test-path',
        testPath: 'test/other/unit/a.test.mts',
        sources: ['src/a.mts'],
        subjectSources: ['src/a.mts'],
        expectedPaths: [],
      },
    )

    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/unit/.test.mts',
        sources: ['src/a.mts'],
      }),
      {
        kind: 'unresolved',
        reason: 'unsupported-test-path',
        testPath: 'test/unit/.test.mts',
        sources: ['src/a.mts'],
        subjectSources: ['src/a.mts'],
        expectedPaths: [],
      },
    )

    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/repo/unit/a.test.mts',
        sources: ['docs/readme.md', 'src/data.json'],
      }),
      {
        kind: 'unresolved',
        reason: 'no-subject-source',
        testPath: 'test/repo/unit/a.test.mts',
        sources: ['docs/readme.md', 'src/data.json'],
        subjectSources: [],
        expectedPaths: [],
      },
    )
  })

  test('classifies single subject source as conforming or move', () => {
    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/repo/unit/vowen/cli.test.mts',
        sources: [
          'src/vowen/cli.mts',
          'template/base/universal/src/vowen/cli.mts',
        ],
      }),
      {
        kind: 'conforming',
        reason: 'path-matches-source',
        testPath: 'test/repo/unit/vowen/cli.test.mts',
        sources: ['src/vowen/cli.mts'],
        subjectSources: ['src/vowen/cli.mts'],
        expectedPaths: ['test/repo/unit/vowen/cli.test.mts'],
      },
    )

    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/unit/cli.test.mts',
        sources: ['scripts/vowen/sub/cli.mts'],
      }),
      {
        kind: 'move',
        reason: 'path-differs-from-source',
        testPath: 'test/unit/cli.test.mts',
        sources: ['scripts/vowen/sub/cli.mts'],
        subjectSources: ['scripts/vowen/sub/cli.mts'],
        expectedPaths: ['test/vowen/unit/sub/cli.test.mts'],
      },
    )
  })

  test('handles exact match and first-non-fixture-import across multiple sources', () => {
    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/repo/unit/a.test.mts',
        sources: ['src/a.mts', 'src/b.mts'],
      }),
      {
        kind: 'conforming',
        reason: 'path-matches-source',
        testPath: 'test/repo/unit/a.test.mts',
        sources: ['src/a.mts', 'src/b.mts'],
        subjectSources: ['src/a.mts', 'src/b.mts'],
        expectedPaths: ['test/repo/unit/a.test.mts'],
      },
    )

    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/unit/c.test.mts',
        sources: ['src/a.mts', 'src/b.mts'],
      }),
      {
        kind: 'move',
        reason: 'first-non-fixture-import',
        testPath: 'test/unit/c.test.mts',
        sources: ['src/a.mts', 'src/b.mts'],
        subjectSources: ['src/a.mts', 'src/b.mts'],
        expectedPaths: ['test/repo/unit/c.test.mts'],
      },
    )

    assert.deepEqual(
      classifyTestPath({
        testPath: 'test/unit/a.test.mts',
        sources: ['src/a.mts', 'test/fixtures/helper.mts'],
      }),
      {
        kind: 'move',
        reason: 'first-non-fixture-import',
        testPath: 'test/unit/a.test.mts',
        sources: ['src/a.mts', 'test/fixtures/helper.mts'],
        subjectSources: ['src/a.mts'],
        expectedPaths: ['test/repo/unit/a.test.mts'],
      },
    )
  })
})

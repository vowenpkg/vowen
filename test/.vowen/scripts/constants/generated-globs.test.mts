import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AUTHORED_BUILD_IGNORE_EXCEPTIONS,
  GENERATED_GLOBS,
  GENERATED_HOOK_SHARED_BASENAMES,
  GENERATED_SOURCE_GLOBS,
  isAuthoredBuildSegment,
  isGeneratedArtifactName,
  isGeneratedPath,
  isGeneratedSourcePath,
  NEVER_GATED_SEGMENTS,
  withAuthoredBuildExceptions,
} from '../../../../.vowen/scripts/constants/generated-globs.mts'

test('exported glob and segment constants contain expected entries', () => {
  assert.deepEqual(GENERATED_GLOBS, [
    '**/build/**',
    '**/dist/**',
    '**/out/**',
    '**/target/**',
    '**/test/fixtures/**',
    '**/upstream/**',
  ])
  assert.deepEqual(AUTHORED_BUILD_IGNORE_EXCEPTIONS, [
    '!**/scripts/build/**/',
    '!**/scripts/build/**',
    '!**/scripts/repo/build/**/',
    '!**/scripts/repo/build/**/*.mts',
  ])
  assert.ok(NEVER_GATED_SEGMENTS.has('.cache'))
  assert.ok(NEVER_GATED_SEGMENTS.has('build'))
  assert.ok(NEVER_GATED_SEGMENTS.has('vendor'))
  assert.ok(
    GENERATED_HOOK_SHARED_BASENAMES.has('dispatch-manifest.generated.json'),
  )
  assert.ok(GENERATED_HOOK_SHARED_BASENAMES.has('index.cjs'))
  assert.ok(GENERATED_SOURCE_GLOBS.includes('**/*.generated.mts'))
  assert.ok(GENERATED_SOURCE_GLOBS.includes('**/template/generated/**'))
})

test('isGeneratedArtifactName detects .generated.* suffixes regardless of path separator', () => {
  for (const ext of ['cjs', 'cts', 'js', 'json', 'mjs', 'mts', 'ts']) {
    assert.equal(isGeneratedArtifactName(`src/foo.generated.${ext}`), true)
    assert.equal(
      isGeneratedArtifactName(`src\\nested\\bar.generated.${ext}`),
      true,
    )
  }
  assert.equal(isGeneratedArtifactName('src/foo.mts'), false)
  assert.equal(isGeneratedArtifactName('src/generated.mts'), false)
  assert.equal(isGeneratedArtifactName('src/foo.generated.yaml'), false)
})

test('isGeneratedSourcePath matches generated artifacts and template/generated paths', () => {
  assert.equal(isGeneratedSourcePath('a/b/file.generated.mts'), true)
  assert.equal(isGeneratedSourcePath('template/generated'), true)
  assert.equal(isGeneratedSourcePath('template/generated/file.ts'), true)
  assert.equal(isGeneratedSourcePath('pkg/template/generated/file.ts'), true)
  assert.equal(isGeneratedSourcePath('pkg\\template\\generated\\file.ts'), true)
  assert.equal(isGeneratedSourcePath('src/template/other.ts'), false)
})

test('withAuthoredBuildExceptions returns a copy unchanged when **/build/** is absent', () => {
  const input = ['**/dist/**', '**/custom/**']
  const result = withAuthoredBuildExceptions(input)
  assert.deepEqual(result, input)
  assert.notEqual(result, input)
})

test('withAuthoredBuildExceptions orders build exceptions and deduplicates floor patterns', () => {
  const input = [
    '**/custom/**',
    '**/build/**',
    '**/dist/**',
    '**/node_modules/**',
    '**/*.d.ts',
  ]
  const result = withAuthoredBuildExceptions(input)

  assert.equal(result[0], '**/custom/**')
  assert.equal(result[1], '**/build/**')
  assert.deepEqual(result.slice(2, 6), [...AUTHORED_BUILD_IGNORE_EXCEPTIONS])
  assert.equal(result[6], '**/build/**/build/**')
  assert.equal(result[7], '**/build/**/*.d.mts')

  assert.equal(result.filter(p => p === '**/dist/**').length, 1)
  assert.equal(result.filter(p => p === '**/node_modules/**').length, 1)
  assert.equal(result.filter(p => p === '**/*.d.ts').length, 1)
  assert.equal(result.filter(p => p === '**/build/**').length, 1)
  assert.ok(result.includes('**/*.d.mts'))
  assert.ok(result.includes('**/*.d.cts'))
  assert.ok(result.includes('**/.claude/hooks/vowen/_shared/index.cjs'))
})

test('isAuthoredBuildSegment recognizes authored build scripts except .d.mts declarations', () => {
  assert.equal(
    isAuthoredBuildSegment(['scripts', 'build', 'task.mts'], 1),
    true,
  )
  assert.equal(
    isAuthoredBuildSegment(['a', 'scripts', 'vowen', 'build', 'task.mts'], 3),
    true,
  )
  assert.equal(
    isAuthoredBuildSegment(['a', 'scripts', 'repo', 'build', 'task.mts'], 3),
    true,
  )
  assert.equal(
    isAuthoredBuildSegment(['scripts', 'build', 'types.d.mts'], 1),
    false,
  )
  assert.equal(isAuthoredBuildSegment(['pkg', 'build', 'out.js'], 1), false)
  assert.equal(isAuthoredBuildSegment([], 0), false)
})

test('isGeneratedPath classifies generated trees, fixtures, binary/buildinfo, and source files', () => {
  assert.equal(isGeneratedPath('src/table.generated.mts'), true)
  assert.equal(isGeneratedPath('pkg/template/generated/a.ts'), true)
  assert.equal(isGeneratedPath('test/fixtures/sample.json'), true)
  assert.equal(isGeneratedPath('pkg/test/fixtures/sample.json'), true)
  assert.equal(isGeneratedPath('pkg\\test\\fixtures\\sample.json'), true)
  assert.equal(isGeneratedPath('assets/parser.wasm'), true)
  assert.equal(isGeneratedPath('tsconfig.tsbuildinfo'), true)

  for (const seg of ['build', 'dist', 'out', 'target', 'upstream']) {
    assert.equal(isGeneratedPath(`pkg/${seg}/index.js`), true)
    assert.equal(isGeneratedPath(`${seg}/index.js`), true)
  }

  assert.equal(isGeneratedPath('scripts/build/bundle.mts'), false)
  assert.equal(isGeneratedPath('scripts/vowen/build/bundle.mts'), false)
  assert.equal(isGeneratedPath('scripts/repo/build/bundle.mts'), false)
  assert.equal(isGeneratedPath('scripts/build/types.d.mts'), true)
  assert.equal(isGeneratedPath('src/dist.ts'), false)
  assert.equal(isGeneratedPath('src/index.mts'), false)
})

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compilerBuildEntries,
  hasCompilerBuild,
} from '../../../../.vowen/scripts/build/compiler.mts'

test('compilerBuildEntries returns own native and perry build scripts in order', () => {
  assert.deepEqual(compilerBuildEntries({}), [])
  assert.deepEqual(compilerBuildEntries({ scripts: undefined }), [])
  assert.deepEqual(
    compilerBuildEntries({ scripts: { build: 'tsc', test: 'node --test' } }),
    [],
  )
  assert.deepEqual(
    compilerBuildEntries({ scripts: { 'build:perry': 'perry build' } }),
    ['build:perry'],
  )
  assert.deepEqual(
    compilerBuildEntries({
      scripts: {
        'build:native': 'cargo build',
        'build:perry': 'perry build',
        lint: 'oxlint',
      },
    }),
    ['build:native', 'build:perry'],
  )
})

test('hasCompilerBuild detects build scripts and first-party compiler manifests', () => {
  assert.equal(
    hasCompilerBuild([], { scripts: { 'build:native': 'make' } }),
    true,
  )
  assert.equal(hasCompilerBuild(['crates/app/Cargo.toml'], {}), true)
  assert.equal(hasCompilerBuild(['native\\CMakeLists.txt'], {}), true)
  assert.equal(hasCompilerBuild(['cmd/tool/go.mod'], {}), true)

  assert.equal(hasCompilerBuild([], {}), false)
  assert.equal(hasCompilerBuild(['package.json', 'src/index.mts'], {}), false)
  assert.equal(hasCompilerBuild(['upstream/foo/Cargo.toml'], {}), false)
  assert.equal(hasCompilerBuild(['node_modules/pkg/CMakeLists.txt'], {}), false)
  assert.equal(hasCompilerBuild(['test/fixtures/go.mod'], {}), false)
  assert.equal(hasCompilerBuild(['tests/sample/Cargo.toml'], {}), false)
  assert.equal(hasCompilerBuild(['packages/a/fixtures/Cargo.toml'], {}), false)
})

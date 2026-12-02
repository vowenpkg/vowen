import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveCleanPlan, runClean } from '../../.vowen/scripts/clean.mts'
import { isGeneratedPath } from '../../.vowen/scripts/constants/generated-globs.mts'

const sources = [
  'scripts/build/index.mjs',
  'scripts/build/nested/schema.json',
  '.vowen/scripts/build/task.mts',
  'packages/example/scripts/build/task.js',
]

const outputs = [
  'build/output.js',
  'dist/output.js',
  'tmp/output.js',
  'packages/example/build/output.js',
  'packages/example/dist/output.js',
]

test('clean preserves build scripts while removing output', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'clean-build-source-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of [...sources, ...outputs]) {
    const target = path.join(root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, file)
  }
  await runClean(resolveCleanPlan(root, { cache: true, nodeModules: true }))
  for (const file of sources) {
    assert.equal(readFileSync(path.join(root, file), 'utf8'), file)
  }
  for (const file of outputs) {
    assert.equal(existsSync(path.join(root, file)), false, file)
  }
})

test('build script namespaces are source on Unix and Windows', () => {
  for (const file of sources) {
    assert.equal(isGeneratedPath(file), false, file)
    assert.equal(isGeneratedPath(file.replaceAll('/', '\\')), false, file)
  }
  for (const file of [
    ...outputs.filter(outputPath => !outputPath.startsWith('tmp/')),
    'scripts/build/dist/output.js',
    'scripts/build/build/output.js',
    'scripts/build/task.generated.mjs',
    'scripts/build/task.d.mts',
  ]) {
    assert.equal(isGeneratedPath(file), true, file)
  }
})

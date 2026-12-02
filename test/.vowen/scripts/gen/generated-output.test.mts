import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  retireGeneratedOutput,
  writeGeneratedOutput,
} from '../../../../.vowen/scripts/gen/generated-output.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-generated-output-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('retireGeneratedOutput ignores unknown names, missing outputs, directories, and empty files', t => {
  const dir = makeTempDir(t)

  const unknownOutput = path.join(dir, 'custom.generated.txt')
  writeFileSync(unknownOutput, 'data')
  retireGeneratedOutput(unknownOutput)
  assert.equal(existsSync(unknownOutput), true)

  const missingOutput = path.join(dir, 'dispatch-table.generated.mts')
  const retiredSibling = path.join(dir, 'dispatch-table.mts')
  writeFileSync(retiredSibling, 'old')
  retireGeneratedOutput(missingOutput)
  assert.equal(existsSync(retiredSibling), true)

  const dirOutput = path.join(dir, 'dispatch-manifest.generated.json')
  const retiredManifest = path.join(dir, 'dispatch-manifest.json')
  mkdirSync(dirOutput)
  writeFileSync(retiredManifest, '{}')
  retireGeneratedOutput(dirOutput)
  assert.equal(existsSync(retiredManifest), true)

  const emptyOutput = path.join(dir, 'oxlint-plugin.generated.mjs')
  const retiredPlugin = path.join(dir, 'oxlint-plugin.mjs')
  writeFileSync(emptyOutput, '')
  writeFileSync(retiredPlugin, 'export default {}')
  retireGeneratedOutput(emptyOutput)
  assert.equal(existsSync(retiredPlugin), true)
})

test('retireGeneratedOutput removes retired file only when target is a file and not a directory', t => {
  const dir = makeTempDir(t)

  const dirRetiredOutput = path.join(dir, 'validators.generated.mts')
  const retiredDir = path.join(dir, 'generated-validators.mts')
  writeFileSync(dirRetiredOutput, 'export const ok = true\n')
  mkdirSync(retiredDir)
  retireGeneratedOutput(dirRetiredOutput)
  assert.equal(existsSync(retiredDir), true)

  const distDir = path.join(dir, 'dist')
  const sharedDir = path.join(dir, '_shared')
  mkdirSync(distDir)
  mkdirSync(sharedDir)
  const snapshotOutput = path.join(distDir, 'vowen-pack.snapshot.generated.cjs')
  const retiredSnapshot = path.join(sharedDir, 'snapshot-vowen-pack.cjs')
  writeFileSync(snapshotOutput, 'module.exports = {}\n')
  writeFileSync(retiredSnapshot, 'old')
  retireGeneratedOutput(snapshotOutput)
  assert.equal(existsSync(retiredSnapshot), false)

  // Calling again when retired file is already absent is a no-op.
  retireGeneratedOutput(snapshotOutput)
})

test('writeGeneratedOutput lifts mirror locks, writes content, and retires old file', t => {
  const dir = makeTempDir(t)
  const output = path.join(dir, 'vowen-pack.generated.cjs')
  const retired = path.join(dir, 'vowen-pack.cjs')

  writeFileSync(output, 'old generated\n')
  chmodSync(output, 0o444)
  writeFileSync(retired, 'old hand-written\n')

  writeGeneratedOutput(output, 'new generated\n')

  assert.equal(readFileSync(output, 'utf8'), 'new generated\n')
  assert.equal(statSync(output).mode & 0o777, 0o444)
  assert.equal(existsSync(retired), false)
})

import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  which,
  whichLocalBin,
  whichSync,
} from '../../../../../.vowen/scripts/exe/path/which.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-which-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createExecutable(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, name)
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n', 'utf8')
  chmodSync(filePath, 0o755)
  return filePath
}

test('whichSync returns path-like inputs unchanged', () => {
  const pathInputs = [
    '.',
    '..',
    '/usr/local/bin/tool',
    './relative/tool',
    'nested\\tool',
    'C:\\tools\\app.exe',
    'd:/tools/app.exe',
    '\\\\server\\share\\tool.exe',
  ]
  for (const input of pathInputs) {
    assert.equal(whichSync(input), input)
  }
})

test('whichSync finds binaries on custom path and respects all option', t => {
  const dir = createTempDir(t)
  const binA = path.join(dir, 'bin-a')
  const binB = path.join(dir, 'bin-b')
  const toolA = createExecutable(binA, 'my-tool')
  const toolB = createExecutable(binB, 'my-tool')
  const searchPath = [binA, binB].join(path.delimiter)

  assert.equal(whichSync('my-tool', { path: searchPath }), toolA)
  assert.deepEqual(whichSync('my-tool', { all: true, path: searchPath }), [
    toolA,
    toolB,
  ])
})

test('whichSync treats scoped package names as command names and returns null when missing', t => {
  const dir = createTempDir(t)
  assert.equal(whichSync('@scope/pkg', { path: dir }), null)
  assert.equal(whichSync('nonexistent-vowen-bin', { path: dir }), null)
})

test('whichSync catches errors and returns null when nothrow is false', t => {
  const dir = createTempDir(t)
  assert.equal(
    whichSync('missing-vowen-bin', { nothrow: false, path: dir }),
    null,
  )
})

test('which returns path-like inputs unchanged', async () => {
  const pathInputs = [
    '.',
    '..',
    '/abs/bin/tool',
    'sub/tool',
    'C:\\bin\\tool.exe',
    '\\\\host\\share\\tool',
  ]
  for (const input of pathInputs) {
    assert.equal(await which(input), input)
  }
})

test('which resolves binaries asynchronously and handles missing or throwing lookups', async t => {
  const dir = createTempDir(t)
  const binA = path.join(dir, 'bin-a')
  const binB = path.join(dir, 'bin-b')
  const toolA = createExecutable(binA, 'async-tool')
  const toolB = createExecutable(binB, 'async-tool')
  const searchPath = [binA, binB].join(path.delimiter)

  assert.equal(await which('async-tool', { path: searchPath }), toolA)
  assert.deepEqual(await which('async-tool', { all: true, path: searchPath }), [
    toolA,
    toolB,
  ])
  assert.equal(await which('@scope/pkg', { path: dir }), null)
  assert.equal(await which('missing-async-bin', { path: dir }), null)
  assert.equal(
    await which('missing-async-bin', { nothrow: false, path: dir }),
    null,
  )
})

test('whichLocalBin resolves from cwd, explicit path, PATH fallback, and returns undefined when absent', t => {
  const dir = createTempDir(t)
  const projectDir = path.join(dir, 'project')
  const localBinDir = path.join(projectDir, 'node_modules', '.bin')
  const customBinDir = path.join(dir, 'custom-bin')
  const globalBinDir = path.join(dir, 'global-bin')

  const localTool = createExecutable(localBinDir, 'local-cmd')
  const customTool = createExecutable(customBinDir, 'custom-cmd')
  const globalTool = createExecutable(globalBinDir, 'global-cmd')

  assert.equal(whichLocalBin('local-cmd', { cwd: projectDir }), localTool)
  assert.equal(whichLocalBin('custom-cmd', { path: customBinDir }), customTool)

  const originalPath = process.env.PATH
  t.after(() => {
    if (originalPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = originalPath
    }
  })
  process.env.PATH = globalBinDir

  assert.equal(whichLocalBin('global-cmd', { cwd: projectDir }), globalTool)
  assert.equal(whichLocalBin('definitely-missing-cmd'), undefined)
})

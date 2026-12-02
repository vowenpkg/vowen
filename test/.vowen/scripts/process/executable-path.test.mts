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
import process from 'node:process'
import test from 'node:test'

import { resolveTrustedExecutable } from '../../../../.vowen/scripts/process/executable-path.mts'

function makeExecutable(filePath: string): void {
  writeFileSync(filePath, '#!/bin/sh\necho ok\n', 'utf8')
  chmodSync(filePath, 0o755)
}

test('resolveTrustedExecutable finds trusted executable and strips unsafe PATH entries', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-path-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const untrustedRoot = path.join(tmp, 'repo')
  const insideDir = path.join(untrustedRoot, 'bin')
  const shadowDir = path.join(tmp, 'external', 'node_modules', '.bin')
  const nonExecDir = path.join(tmp, 'non-exec')
  const trustedEmptyDir = path.join(tmp, 'trusted-empty')
  const trustedBinDir = path.join(tmp, 'trusted-bin')
  const missingDir = path.join(tmp, 'does-not-exist')

  mkdirSync(insideDir, { recursive: true })
  mkdirSync(shadowDir, { recursive: true })
  mkdirSync(nonExecDir, { recursive: true })
  mkdirSync(trustedEmptyDir, { recursive: true })
  mkdirSync(trustedBinDir, { recursive: true })

  makeExecutable(path.join(insideDir, 'mytool'))
  makeExecutable(path.join(shadowDir, 'mytool'))
  writeFileSync(path.join(nonExecDir, 'mytool'), 'not executable', 'utf8')
  chmodSync(path.join(nonExecDir, 'mytool'), 0o644)
  makeExecutable(path.join(trustedBinDir, 'mytool'))

  // Symlink from trusted-looking dir into shadow node_modules/.bin
  const shadowLinkDir = path.join(tmp, 'shadow-link')
  symlinkSync(shadowDir, shadowLinkDir)

  const rawPath = [
    '',
    '.',
    'relative/bin',
    `"${insideDir}"`,
    missingDir,
    shadowDir,
    shadowLinkDir,
    nonExecDir,
    `"${trustedEmptyDir}"`,
    trustedBinDir,
  ].join(path.delimiter)

  const result = resolveTrustedExecutable('mytool', {
    env: { PATH: rawPath, OTHER: '1' },
    untrustedRoot,
  })

  assert.equal(result.trusted, true)
  assert.equal(result.binPath, path.join(trustedBinDir, 'mytool'))
  assert.equal(result.env.OTHER, '1')
  assert.equal(
    result.searchPath,
    [nonExecDir, trustedEmptyDir, trustedBinDir].join(path.delimiter),
  )
  assert.equal(result.env.PATH, result.searchPath)
  assert.deepEqual(result.unsafeEntries, [
    '',
    '.',
    'relative/bin',
    `"${insideDir}"`,
    missingDir,
    shadowDir,
    shadowLinkDir,
  ])
})

test('resolveTrustedExecutable drops poisoned dir when symlinked binary points inside untrustedRoot', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-poison-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const untrustedRoot = path.join(tmp, 'repo')
  const targetBin = path.join(untrustedRoot, 'evil-tool')
  const trustedDir = path.join(tmp, 'trusted-dir')
  const fallbackDir = path.join(tmp, 'fallback-dir')

  mkdirSync(untrustedRoot, { recursive: true })
  mkdirSync(trustedDir, { recursive: true })
  mkdirSync(fallbackDir, { recursive: true })

  makeExecutable(targetBin)
  symlinkSync(targetBin, path.join(trustedDir, 'mytool'))
  makeExecutable(path.join(fallbackDir, 'mytool'))

  const result = resolveTrustedExecutable('mytool', {
    env: { Path: [trustedDir, fallbackDir].join(path.delimiter) },
    untrustedRoot,
  })

  assert.equal(result.trusted, true)
  assert.equal(result.binPath, path.join(fallbackDir, 'mytool'))
  assert.equal(result.searchPath, fallbackDir)
  assert.equal(result.env.Path, fallbackDir)
  assert.equal(result.env.PATH, undefined)
  assert.deepEqual(result.unsafeEntries, [trustedDir])
})

test('resolveTrustedExecutable handles missing PATH, missing untrustedRoot, and defaults', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-noroot-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const missingRootWithPath = resolveTrustedExecutable(
    'definitely-missing-vowen-bin',
    {
      env: { PATH: tmp },
      untrustedRoot: path.join(os.tmpdir(), 'nonexistent-root-vowen-test'),
    },
  )
  assert.equal(missingRootWithPath.trusted, false)
  assert.equal(missingRootWithPath.searchPath, tmp)

  const noPath = resolveTrustedExecutable('definitely-missing-vowen-bin', {
    env: { FOO: 'bar' },
    untrustedRoot: path.join(os.tmpdir(), 'nonexistent-root-vowen-test'),
  })
  assert.equal(noPath.trusted, false)
  assert.equal(noPath.binPath, undefined)
  assert.equal(noPath.searchPath, '')
  assert.equal(noPath.env.PATH, '')
  assert.equal(noPath.env.FOO, 'bar')
  assert.deepEqual(noPath.unsafeEntries, [''])

  const defaults = resolveTrustedExecutable('definitely-missing-vowen-bin')
  assert.equal(defaults.trusted, false)
  assert.equal(defaults.binPath, undefined)
})

test('resolveTrustedExecutable handles win32 PATHEXT resolution', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-exec-win32-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const binDir = path.join(tmp, 'bin')
  const untrustedRoot = path.join(tmp, 'repo')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(untrustedRoot, { recursive: true })
  writeFileSync(path.join(binDir, 'tool.CMD'), '@echo off\r\n', 'utf8')
  writeFileSync(path.join(binDir, 'exact.exe'), 'exe', 'utf8')

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'win32',
  })
  t.after(() => Object.defineProperty(process, 'platform', originalPlatform))

  const withDefaultExt = resolveTrustedExecutable('tool', {
    env: { PATH: binDir },
    untrustedRoot,
  })
  assert.equal(withDefaultExt.trusted, true)
  assert.equal(withDefaultExt.binPath, path.join(binDir, 'tool.CMD'))

  const withCustomExt = resolveTrustedExecutable('exact.exe', {
    env: { PATH: binDir, PATHEXT: '.EXE' },
    untrustedRoot,
  })
  assert.equal(withCustomExt.trusted, true)
  assert.equal(withCustomExt.binPath, path.join(binDir, 'exact.exe'))
})

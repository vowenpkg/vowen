import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { resolveSanitizedExecutable } from '../../../.vowen/scripts/exe/path/sanitize.mts'
import {
  which,
  whichLocalBin,
  whichSync,
} from '../../../.vowen/scripts/exe/path/which.mts'

function makeExecutable(filename: string): void {
  writeFileSync(filename, '#!/bin/sh\nexit 0\n')
  chmodSync(filename, 0o755)
}

test('which preserves path inputs and searches only the supplied PATH', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-which-'))
  try {
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    mkdirSync(first)
    mkdirSync(second)
    makeExecutable(path.join(first, 'sample-tool'))
    makeExecutable(path.join(second, 'sample-tool'))

    assert.equal(
      whichSync('sample-tool', { path: first }),
      path.join(first, 'sample-tool'),
    )
    assert.deepEqual(
      whichSync('sample-tool', {
        path: `${first}${path.delimiter}${second}`,
        all: true,
      }),
      [path.join(first, 'sample-tool'), path.join(second, 'sample-tool')],
    )
    assert.equal(whichSync('./relative-tool', { all: true }), './relative-tool')
    assert.equal(whichSync('missing-tool', { path: root, nothrow: true }), null)
    assert.equal(
      await which('sample-tool', { path: second }),
      path.join(second, 'sample-tool'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('whichLocalBin prefers the project local bin directory', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-local-bin-'))
  try {
    const local = path.join(root, 'node_modules', '.bin')
    const global = path.join(root, 'global')
    mkdirSync(local, { recursive: true })
    mkdirSync(global)
    makeExecutable(path.join(local, 'local-tool'))
    makeExecutable(path.join(global, 'local-tool'))
    assert.equal(
      whichLocalBin('local-tool', { cwd: root, path: global }),
      path.join(global, 'local-tool'),
    )
    assert.equal(
      whichLocalBin('local-tool', { cwd: root }),
      path.join(local, 'local-tool'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sanitized lookup drops hostile PATH entries and keeps only trusted entries', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sanitize-'))
  try {
    const hostile = path.join(root, 'checkout')
    const hostileBin = path.join(hostile, 'bin')
    const trusted = path.join(root, 'trusted')
    mkdirSync(hostileBin, { recursive: true })
    mkdirSync(trusted)
    makeExecutable(path.join(hostileBin, 'safe-tool'))
    makeExecutable(path.join(trusted, 'safe-tool'))
    const env = {
      PATH: `${hostileBin}${path.delimiter}${trusted}${path.delimiter}.`,
    }

    const result = resolveSanitizedExecutable('safe-tool', {
      env,
      untrustedRoot: hostile,
    })
    assert.equal(result.binPath, path.join(trusted, 'safe-tool'))
    assert.equal(result.searchPath, trusted)
    assert.equal(result.env.PATH, trusted)
    assert.deepEqual(result.unsafeEntries, [hostileBin, '.'])
    assert.equal(
      env.PATH,
      `${hostileBin}${path.delimiter}${trusted}${path.delimiter}.`,
    )
    assert.equal(result.trusted, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sanitized lookup poisons a trusted PATH directory with an untrusted symlink', t => {
  if (process.platform === 'win32') {
    t.skip('symlink creation requires extra privileges on Windows')
  }
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-symlink-'))
  try {
    const hostile = path.join(root, 'checkout')
    const hostileBin = path.join(hostile, 'bin')
    const trusted = path.join(root, 'trusted')
    mkdirSync(hostileBin, { recursive: true })
    mkdirSync(trusted)
    makeExecutable(path.join(hostileBin, 'bad-tool'))
    symlinkSync(
      path.join(hostileBin, 'bad-tool'),
      path.join(trusted, 'bad-tool'),
    )

    const result = resolveSanitizedExecutable('bad-tool', {
      env: { PATH: trusted },
      untrustedRoot: hostile,
      untrustedFallback: 'all',
    })
    assert.equal(result.binPath, undefined)
    assert.equal(result.searchPath, '')
    assert.deepEqual(result.unsafeEntries, [trusted])
    assert.equal(result.trusted, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  installCommand,
  requireSupportedNodeVersion,
} from '../../src/vowen/cli.mjs'
import { writeSnapshotLauncher } from '../../src/vowen/snapshot.mjs'

test('the Node version gate accepts supported releases and rejects older or malformed versions', () => {
  for (const version of ['26.0.0', '26.12.0', '27.0.0', '100.0.0']) {
    assert.equal(requireSupportedNodeVersion(version), undefined)
  }
  assert.equal(requireSupportedNodeVersion(), undefined)
  for (const version of [
    '0.12.0',
    '22.22.2',
    '24.22.1',
    '25.9.9',
    '',
    'unknown',
    '26e-1.0.0',
  ]) {
    assert.throws(() => requireSupportedNodeVersion(version), {
      message: 'Vowen requires Node.js 26+',
    })
  }
})

test('installer command output selects the caller platform and preserves quoted executable paths', () => {
  const windows = Object.freeze({
    platform: 'win32',
    node: 'C:\\Program Files\\nodejs\\node.exe',
    entry: '\\\\server\\share\\vowen tools\\bin\\vowen.mjs',
  })
  assert.deepEqual(installCommand(windows), {
    file: 'bin/vowen.cmd',
    contents:
      '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "\\\\server\\share\\vowen tools\\bin\\vowen.mjs" %*\r\n',
  })
  assert.deepEqual(windows, {
    platform: 'win32',
    node: 'C:\\Program Files\\nodejs\\node.exe',
    entry: '\\\\server\\share\\vowen tools\\bin\\vowen.mjs',
  })
  assert.deepEqual(
    installCommand({
      platform: 'linux',
      node: "/owned/node's runtime",
      entry: "/owned/vowen's tools/bin/vowen.mjs",
    }),
    {
      file: 'bin/vowen',
      contents:
        "#!/bin/sh\nexec '/owned/node'\\''s runtime' '/owned/vowen'\\''s tools/bin/vowen.mjs' \"$@\"\n",
    },
  )
})

test('Windows snapshot launcher generation writes only the command artifact without running a compiler or Node', t => {
  const build = mkdtempSync(path.join(os.tmpdir(), 'vowen-windows-launcher-'))
  t.after(() => rmSync(build, { recursive: true, force: true }))
  // A deliberately absent Windows executable proves artifact generation is lexical.
  const options = Object.freeze({
    platform: 'win32',
    node: 'D:\\Local tools\\node.exe',
    nodeStat: Object.freeze({ size: 1n, mtimeNs: 0n, ino: 1n }),
    blob: path.join(build, 'hooks.blob'),
  })
  const result = writeSnapshotLauncher(build, options)
  assert.deepEqual(result, {
    kind: 'cmd',
    launcher: path.join(build, 'vowen-hook.cmd'),
  })
  assert.deepEqual(readdirSync(build), ['vowen-hook.cmd'])
  assert.equal(
    readFileSync(result.launcher, 'utf8'),
    `@echo off\r\n"D:\\Local tools\\node.exe" "${path.join(build, 'dispatch.cjs')}" %*\r\n`,
  )
  assert.equal(options.node, 'D:\\Local tools\\node.exe')
  assert.equal(options.blob, path.join(build, 'hooks.blob'))
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  installCommand,
  requireSupportedNodeVersion,
} from '../../src/vowen/cli.mts'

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
      entry: "/owned/vowen's tools/bin/vowen.mts",
    }),
    {
      file: 'bin/vowen',
      contents:
        "#!/bin/sh\nexec '/owned/node'\\''s runtime' '/owned/vowen'\\''s tools/bin/vowen.mts' \"$@\"\n",
    },
  )
})

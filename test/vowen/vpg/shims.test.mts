import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  PURL_GUARD_SHIM_COMMANDS,
  posixPurlGuardShimLines,
  purlGuardBinaryPath,
  purlGuardSentinel,
  windowsPurlGuardShimLines,
} from '../../../packages/vowen-purl-guard/shims.mts'

test('PURL Guard binary path and package-manager list include supported ecosystems', () => {
  assert.equal(
    purlGuardBinaryPath('/runtime', false),
    path.join('/runtime', 'bin', 'vowen-purl-guard'),
  )
  assert.equal(
    purlGuardBinaryPath('/runtime', true),
    path.join('/runtime', 'bin', 'vowen-purl-guard.exe'),
  )
  assert.equal(
    purlGuardBinaryPath('/runtime'),
    path.join(
      '/runtime',
      'bin',
      process.platform === 'win32'
        ? 'vowen-purl-guard.exe'
        : 'vowen-purl-guard',
    ),
  )
  assert.deepEqual(PURL_GUARD_SHIM_COMMANDS, [
    'npm',
    'pnpm',
    'yarn',
    'zpm',
    'vlt',
    'aube',
    'mise',
    'pip',
    'pip3',
    'uv',
    'cargo',
    'go',
    'mvn',
    'gradle',
    'gem',
    'bundle',
    'bundler',
    'nuget',
    'dotnet',
  ])
})

test('PURL Guard generates valid POSIX and Windows shims for every supported ecosystem', () => {
  for (const command of PURL_GUARD_SHIM_COMMANDS) {
    const sentinel = purlGuardSentinel(command)
    const posix = posixPurlGuardShimLines(
      command,
      `/usr/local/bin/${command}`,
      '/runtime/bin/vowen-purl-guard',
    ).join('\n')
    assert.ok(posix.includes(sentinel), `${command} POSIX sentinel`)
    assert.ok(
      posix.includes(`'/usr/local/bin/${command}'`),
      `${command} POSIX target`,
    )
    const win = windowsPurlGuardShimLines(
      command,
      `C:\\Tools\\${command}.exe`,
      'C:\\runtime\\bin\\vowen-purl-guard.exe',
    ).join('\n')
    assert.ok(win.includes(sentinel), `${command} Windows sentinel`)
    assert.ok(
      win.includes(`C:\\Tools\\${command}.exe`),
      `${command} Windows target`,
    )
  }
})

test('PURL Guard recursion sentinel and POSIX wrapper safely quote paths', () => {
  assert.equal(purlGuardSentinel('pip-3'), 'VOWEN_PURL_GUARD_ACTIVE_PIP_3')
  const body = posixPurlGuardShimLines(
    'pnpm',
    "/tmp/a'b/pnpm",
    '/runtime/bin/vowen-purl-guard',
  ).join('\n')
  assert.match(body, /VOWEN_PURL_GUARD_ACTIVE_PNPM/u)
  assert.match(body, /a'\\''b/u)
  assert.match(body, /vowen-purl-guard/u)
})

test('PURL Guard Windows wrapper preserves executable and arguments', () => {
  const body = windowsPurlGuardShimLines(
    'cargo',
    'C:\\Tools\\cargo.exe',
    'C:\\runtime\\bin\\vowen-purl-guard.exe',
  ).join('\n')
  assert.match(body, /VOWEN_PURL_GUARD_ACTIVE_CARGO/u)
  assert.match(body, /C:\\Tools\\cargo\.exe/u)
  assert.match(body, /%\*/u)
})

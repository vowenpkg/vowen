import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NPM_MIN,
  PNPM_NATIVE_WEB_AUTH,
  atLeast,
  compareVersions,
  hasPty,
  otpCommand,
  planOtpRun,
  quoteForShell,
} from '../../../../../.vowen/scripts/registry/npm/otp-runner.mts'

test('compareVersions and atLeast compare dotted versions and prereleases', () => {
  assert.equal(compareVersions('11.19.0', '11.19.0'), 0)
  assert.equal(compareVersions('11.19.0-rc.1', '11.19.0'), 0)
  assert.equal(compareVersions('11.18.9', '11.19.0'), -1)
  assert.equal(compareVersions('12.0.0', '11.19.0'), 1)
  assert.equal(compareVersions('12', '12.0.0'), 0)

  assert.equal(atLeast(undefined, PNPM_NATIVE_WEB_AUTH), false)
  assert.equal(atLeast('latest', PNPM_NATIVE_WEB_AUTH), false)
  assert.equal(atLeast('11.18.9', PNPM_NATIVE_WEB_AUTH), false)
  assert.equal(atLeast('11.19.0', PNPM_NATIVE_WEB_AUTH), true)
  assert.equal(atLeast('12.1.0', NPM_MIN), true)
})

test('hasPty returns false on win32 and true on POSIX platforms', () => {
  assert.equal(hasPty('win32'), false)
  assert.equal(hasPty('darwin'), true)
  assert.equal(hasPty('linux'), true)
})

test('planOtpRun selects native, pty, npm, or unavailable by capability', () => {
  assert.deepEqual(
    planOtpRun({
      hasTty: true,
      npmVersion: undefined,
      platform: 'win32',
      pnpmVersion: undefined,
    }),
    {
      reason: 'a real terminal is attached, so the prompt works unwrapped',
      strategy: 'native',
    },
  )

  assert.deepEqual(
    planOtpRun({
      hasTty: false,
      npmVersion: undefined,
      platform: 'win32',
      pnpmVersion: '11.19.0',
    }),
    {
      reason: 'pnpm 11.19.0 >= 11.19.0 does web auth without a TTY',
      strategy: 'native',
    },
  )

  assert.deepEqual(
    planOtpRun({
      hasTty: false,
      npmVersion: undefined,
      platform: 'darwin',
      pnpmVersion: '11.10.0',
    }),
    {
      reason: 'pnpm 11.10.0 < 11.19.0, so wrap it in a PTY via script(1)',
      strategy: 'pty',
    },
  )

  assert.deepEqual(
    planOtpRun({
      hasTty: false,
      npmVersion: undefined,
      platform: 'linux',
      pnpmVersion: undefined,
    }),
    {
      reason: 'pnpm version unknown, so wrap it in a PTY via script(1)',
      strategy: 'pty',
    },
  )

  assert.deepEqual(
    planOtpRun({
      hasTty: false,
      npmVersion: '12.0.0',
      platform: 'win32',
      pnpmVersion: '11.10.0',
    }),
    {
      reason:
        'no script(1) on win32; npm 12.0.0 >= 12.0.0 carries the same stage surface',
      strategy: 'npm',
    },
  )

  assert.deepEqual(
    planOtpRun({
      hasTty: false,
      npmVersion: '11.0.0',
      platform: 'win32',
      pnpmVersion: '11.10.0',
    }),
    {
      reason: 'no TTY, pnpm < 11.19.0, no script(1) on win32, and npm < 12.0.0',
      strategy: 'unavailable',
    },
  )
})

test('otpCommand and quoteForShell build platform-specific command invocations', () => {
  assert.equal(quoteForShell('plain'), "'plain'")
  assert.equal(quoteForShell("it's"), "'it'\\''s'")

  assert.deepEqual(
    otpCommand({ reason: 'npm', strategy: 'npm' }, 'win32', [
      'stage',
      'approve',
    ]),
    { args: ['stage', 'approve'], command: 'npm' },
  )

  assert.deepEqual(
    otpCommand({ reason: 'native', strategy: 'native' }, 'darwin', [
      'stage',
      'list',
    ]),
    { args: ['stage', 'list'], command: 'pnpm' },
  )

  assert.deepEqual(
    otpCommand({ reason: 'pty', strategy: 'pty' }, 'linux', ['stage', "a'b"]),
    {
      args: ['-q', '-c', "'pnpm' 'stage' 'a'\\''b'", '/dev/null'],
      command: 'script',
    },
  )

  assert.deepEqual(
    otpCommand({ reason: 'pty', strategy: 'pty' }, 'darwin', [
      'stage',
      'approve',
    ]),
    {
      args: ['-q', '/dev/null', 'pnpm', 'stage', 'approve'],
      command: 'script',
    },
  )

  assert.equal(
    otpCommand({ reason: 'none', strategy: 'unavailable' }, 'win32', ['stage']),
    undefined,
  )
})

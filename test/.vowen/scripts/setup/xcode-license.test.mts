import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  probeXcodeLicense,
  setupXcodeLicense,
  xcodeLicenseFailure,
  xcodeLicenseIsAccepted,
} from '../../../../.vowen/scripts/setup/xcode-license.mts'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'
import type {
  RunCommand,
  RunCommandOptions,
} from '../../../../.vowen/scripts/setup/ecosystems.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

function createStubLogger(): { entries: LogEntry[]; logger: Logger } {
  const entries: LogEntry[] = []
  const record =
    (level: LogEntry['level']) =>
    (message: string): void => {
      entries.push({ level, message })
    }
  return {
    entries,
    logger: {
      error: record('error'),
      fail: record('fail'),
      info: record('info'),
      log: record('log'),
      success: record('success'),
      warn: record('warn'),
    } as unknown as Logger,
  }
}

async function withTTY(
  stdinTTY: boolean,
  stdoutTTY: boolean,
  operation: () => Promise<void>,
): Promise<void> {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: stdinTTY,
  })
  Object.defineProperty(process.stdout, 'isTTY', {
    configurable: true,
    value: stdoutTTY,
  })
  try {
    await operation()
  } finally {
    if (stdinDesc) {
      Object.defineProperty(process.stdin, 'isTTY', stdinDesc)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
    if (stdoutDesc) {
      Object.defineProperty(process.stdout, 'isTTY', stdoutDesc)
    } else {
      delete (process.stdout as { isTTY?: boolean }).isTTY
    }
  }
}

test('xcodeLicenseIsAccepted and xcodeLicenseFailure classify probe results', () => {
  assert.equal(
    xcodeLicenseIsAccepted({ exitCode: 0, stderr: '', stdout: '' }),
    true,
  )
  assert.equal(
    xcodeLicenseIsAccepted({ exitCode: 69, stderr: '', stdout: '' }),
    false,
  )

  assert.equal(
    xcodeLicenseFailure({
      exitCode: 69,
      stderr: 'You have not agreed to the Xcode license agreements.',
      stdout: '',
    }),
    'Xcode license is not accepted',
  )
  assert.equal(
    xcodeLicenseFailure({
      exitCode: 69,
      stderr: '',
      stdout: 'Please accept the license agreement',
    }),
    'Xcode license is not accepted',
  )
  assert.equal(
    xcodeLicenseFailure({
      exitCode: 1,
      stderr: 'xcrun: error: active developer directory does not exist',
      stdout: '',
    }),
    'Xcode command-line tools are unavailable',
  )
  assert.equal(
    xcodeLicenseFailure({
      exitCode: 1,
      stderr:
        'xcrun: error: unable to find utility "git", not a developer tool',
      stdout: '',
    }),
    'Xcode command-line tools are unavailable',
  )
  assert.equal(
    xcodeLicenseFailure({
      exitCode: 42,
      stderr: 'unexpected failure',
      stdout: '',
    }),
    'Xcode license status probe failed with exit 42',
  )
})

test('probeXcodeLicense returns undefined on non-darwin and runs xcrun on darwin', async () => {
  const calls: Array<{
    args: readonly string[]
    command: string
    options: RunCommandOptions | undefined
  }> = []
  const runCommand: RunCommand = async (command, args, options) => {
    calls.push({ args, command, options })
    return { exitCode: 0, stderr: '', stdout: '/usr/bin/git\n' }
  }

  assert.equal(
    await probeXcodeLicense({ platform: 'linux', runCommand }),
    undefined,
  )
  assert.equal(calls.length, 0)

  const darwinResult = await probeXcodeLicense({
    platform: 'darwin',
    runCommand,
  })
  assert.deepEqual(darwinResult, {
    exitCode: 0,
    stderr: '',
    stdout: '/usr/bin/git\n',
  })
  assert.deepEqual(calls, [
    {
      args: ['--find', 'git'],
      command: '/usr/bin/xcrun',
      options: { silent: true },
    },
  ])
})

test('setupXcodeLicense skips on non-macOS hosts', async () => {
  const { entries, logger } = createStubLogger()
  const commands: string[] = []

  const result = await setupXcodeLicense({
    logger,
    platform: 'linux',
    runCommand: async command => {
      commands.push(command)
      return { exitCode: 0, stderr: '', stdout: '' }
    },
  })

  assert.deepEqual(result, {
    ok: true,
    reason: 'non-macOS host',
    skipped: true,
  })
  assert.equal(commands.length, 0)
  assert.deepEqual(entries, [
    { level: 'log', message: 'setup:xcode — skipped: non-macOS host' },
  ])
})

test('setupXcodeLicense succeeds immediately when license is already accepted', async () => {
  const { entries, logger } = createStubLogger()

  const result = await setupXcodeLicense({
    logger,
    platform: 'darwin',
    runCommand: async () => ({ exitCode: 0, stderr: '', stdout: '' }),
  })

  assert.deepEqual(result, { ok: true, skipped: false })
  assert.deepEqual(entries, [
    { level: 'success', message: 'Xcode license is accepted.' },
  ])
})

test('setupXcodeLicense fails without --accept when license is not accepted', async () => {
  const { entries, logger } = createStubLogger()

  const result = await setupXcodeLicense({
    logger,
    platform: 'darwin',
    runCommand: async () => ({
      exitCode: 69,
      stderr: 'Xcode license agreements must be accepted',
      stdout: '',
    }),
  })

  assert.deepEqual(result, {
    ok: false,
    reason: 'Xcode license requires acceptance',
    skipped: false,
  })
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.level, 'fail')
  assert.match(entries[0]?.message ?? '', /^Xcode license is not accepted\./u)
})

test('setupXcodeLicense with --accept requires an interactive TTY', async () => {
  for (const [stdinTTY, stdoutTTY] of [
    [false, true],
    [true, false],
  ] as const) {
    const { entries, logger } = createStubLogger()
    const commands: string[] = []
    await withTTY(stdinTTY, stdoutTTY, async () => {
      const result = await setupXcodeLicense({
        accept: true,
        logger,
        platform: 'darwin',
        runCommand: async command => {
          commands.push(command)
          return {
            exitCode: 69,
            stderr: 'license agreement required',
            stdout: '',
          }
        },
      })
      assert.deepEqual(result, {
        ok: false,
        reason: 'foreground terminal required',
        skipped: false,
      })
    })
    assert.deepEqual(commands, ['/usr/bin/xcrun'])
    assert.equal(entries[0]?.level, 'fail')
    assert.match(entries[0]?.message ?? '', /requires a foreground terminal/u)
  }
})

test('setupXcodeLicense fails when sudo acceptance fails or post-accept verification fails', async () => {
  await withTTY(true, true, async () => {
    const sudoFailLogger = createStubLogger()
    let step = 0
    const sudoFail = await setupXcodeLicense({
      accept: true,
      logger: sudoFailLogger.logger,
      platform: 'darwin',
      runCommand: async () => {
        step += 1
        return step === 1
          ? { exitCode: 69, stderr: 'license agreement', stdout: '' }
          : { exitCode: 1, stderr: 'sudo cancelled', stdout: '' }
      },
    })
    assert.deepEqual(sudoFail, {
      ok: false,
      reason: 'Xcode license acceptance failed',
      skipped: false,
    })
    assert.match(
      sudoFailLogger.entries[0]?.message ?? '',
      /command exited 1; wanted exit 0/u,
    )

    const verifyFailLogger = createStubLogger()
    const commands: Array<{ args: readonly string[]; command: string }> = []
    let call = 0
    const verifyFail = await setupXcodeLicense({
      accept: true,
      logger: verifyFailLogger.logger,
      platform: 'darwin',
      runCommand: async (command, args) => {
        commands.push({ args, command })
        call += 1
        if (call === 2) {
          return { exitCode: 0, stderr: '', stdout: '' }
        }
        return { exitCode: 69, stderr: 'still not accepted', stdout: '' }
      },
    })
    assert.deepEqual(verifyFail, {
      ok: false,
      reason: 'Xcode license verification failed',
      skipped: false,
    })
    assert.deepEqual(commands, [
      { args: ['--find', 'git'], command: '/usr/bin/xcrun' },
      {
        args: ['/usr/bin/xcodebuild', '-license', 'accept'],
        command: 'sudo',
      },
      { args: ['--find', 'git'], command: '/usr/bin/xcrun' },
    ])
    assert.match(
      verifyFailLogger.entries[0]?.message ?? '',
      /acceptance did not verify/u,
    )
  })
})

test('setupXcodeLicense accepts and verifies the license in an attended terminal', async () => {
  const { entries, logger } = createStubLogger()
  const commands: Array<{ args: readonly string[]; command: string }> = []
  let call = 0

  await withTTY(true, true, async () => {
    const result = await setupXcodeLicense({
      accept: true,
      logger,
      platform: 'darwin',
      runCommand: async (command, args) => {
        commands.push({ args, command })
        call += 1
        if (call === 1) {
          return { exitCode: 69, stderr: 'license agreements', stdout: '' }
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })
    assert.deepEqual(result, { ok: true, skipped: false })
  })

  assert.deepEqual(commands, [
    { args: ['--find', 'git'], command: '/usr/bin/xcrun' },
    { args: ['/usr/bin/xcodebuild', '-license', 'accept'], command: 'sudo' },
    { args: ['--find', 'git'], command: '/usr/bin/xcrun' },
  ])
  assert.deepEqual(entries, [
    {
      level: 'success',
      message: 'Accepted and verified the Xcode license.',
    },
  ])
})

test('CLI entrypoint runs setupXcodeLicense and maps result.ok to exit code', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-xcode-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/xcode-license.mts',
  )
  const ecoMockPath = path.join(dir, 'ecosystems.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    ecoMockPath,
    `export function resolveEcosystemOptions() {
  const noop = () => {}
  return {
    commandExists: () => false,
    logger: { error: noop, fail: noop, info: noop, log: noop, success: noop, warn: noop },
    platform: process.env.VOWEN_TEST_PLATFORM || 'linux',
    repoRoot: process.cwd(),
    runCommand: async () => ({
      exitCode: Number(process.env.VOWEN_TEST_XCRUN_EXIT || '0'),
      stderr: 'license agreement',
      stdout: '',
    }),
  }
}
export function skipResult(logger, step, reason) {
  logger.log(step + ' — skipped: ' + reason)
  return { ok: true, reason, skipped: true }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/xcode-license.mts') &&
      specifier === './ecosystems.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(ecoMockPath).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--describe'],
    { encoding: 'utf8', env: { ...process.env } },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)

  const okRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--accept'],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_TEST_PLATFORM: 'linux' },
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)

  const failRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_PLATFORM: 'darwin',
        VOWEN_TEST_XCRUN_EXIT: '69',
      },
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
})

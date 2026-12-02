import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { BREW_TAP_PINS } from '../../../../.vowen/scripts/constants/brew-tap-pins.mts'
import {
  brewSkipReason,
  brewTapSlug,
  brewfileDeclaresCask,
  setupBrew,
  tapPinsForBrewfile,
} from '../../../../.vowen/scripts/setup/brew.mts'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'
import type {
  RunCommand,
  RunCommandOptions,
  RunCommandResult,
} from '../../../../.vowen/scripts/setup/ecosystems.mts'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/brew.mts', import.meta.url),
)

function createMockLogger(): {
  readonly fails: string[]
  readonly logger: Logger
  readonly logs: string[]
} {
  const logs: string[] = []
  const fails: string[] = []
  const logger = {
    fail(message: string) {
      fails.push(message)
    },
    log(message: string) {
      logs.push(message)
    },
  } as unknown as Logger
  return { fails, logger, logs }
}

function makeTempRepoWithBrewfile(
  t: { after: (fn: () => void) => void },
  brewfileContent?: string,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-brew-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (brewfileContent !== undefined) {
    const configDir = path.join(dir, '.config', 'repo')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(path.join(configDir, 'Brewfile'), brewfileContent, 'utf8')
  }
  return dir
}

describe('brew.mts', () => {
  it('normalizes tap slugs, detects casks, selects pins, and computes skip reasons', () => {
    assert.equal(brewTapSlug('Homebrew/homebrew-core'), 'homebrew/core')
    assert.equal(brewTapSlug('Homebrew/homebrew-cask'), 'homebrew/cask')
    assert.equal(brewTapSlug('CustomOrg/Homebrew-Tap'), 'customorg/Tap')
    assert.equal(brewTapSlug('single'), 'single/')
    assert.equal(brewTapSlug(''), '/')

    assert.equal(brewfileDeclaresCask('brew "git"\ncask "iterm2"\n'), true)
    assert.equal(brewfileDeclaresCask('  cask "font-foo"\n'), true)
    assert.equal(brewfileDeclaresCask('brew "git"\n# cask "iterm2"\n'), false)

    const coreOnlyPins = tapPinsForBrewfile('brew "git"\n')
    assert.deepEqual(
      coreOnlyPins.map(pin => pin.tap),
      ['Homebrew/homebrew-core'],
    )

    const allPins = tapPinsForBrewfile('brew "git"\ncask "iterm2"\n')
    assert.equal(allPins.length, BREW_TAP_PINS.length)
    assert.deepEqual(
      allPins.map(pin => pin.tap),
      BREW_TAP_PINS.map(pin => pin.tap),
    )

    assert.equal(
      brewSkipReason({ brewfileExists: true, platform: 'win32' }),
      'Homebrew is not available on win32',
    )
    assert.equal(
      brewSkipReason({ brewfileExists: false, platform: 'darwin' }),
      'no .config/repo/Brewfile (repo has not enrolled in the pinned Homebrew bundle)',
    )
    assert.equal(
      brewSkipReason({ brewfileExists: true, platform: 'darwin' }),
      undefined,
    )
    assert.equal(
      brewSkipReason({ brewfileExists: true, platform: 'linux' }),
      undefined,
    )
  })

  it('skips when platform is unsupported, Brewfile is missing, or brew is absent', async t => {
    const repoWithBrewfile = makeTempRepoWithBrewfile(t, 'brew "git"\n')
    const repoWithoutBrewfile = makeTempRepoWithBrewfile(t)

    const winLogger = createMockLogger()
    const winRes = await setupBrew({
      commandExists: () => true,
      logger: winLogger.logger,
      platform: 'win32',
      repoRoot: repoWithBrewfile,
    })
    assert.deepEqual(winRes, {
      ok: true,
      reason: 'Homebrew is not available on win32',
      skipped: true,
    })

    const noFileLogger = createMockLogger()
    const noFileRes = await setupBrew({
      commandExists: () => true,
      logger: noFileLogger.logger,
      platform: 'darwin',
      repoRoot: repoWithoutBrewfile,
    })
    assert.deepEqual(noFileRes, {
      ok: true,
      reason:
        'no .config/repo/Brewfile (repo has not enrolled in the pinned Homebrew bundle)',
      skipped: true,
    })

    const noBrewLogger = createMockLogger()
    const noBrewRes = await setupBrew({
      commandExists: () => false,
      logger: noBrewLogger.logger,
      platform: 'linux',
      repoRoot: repoWithBrewfile,
    })
    assert.deepEqual(noBrewRes, {
      ok: true,
      reason:
        'brew is not installed on this linux machine (install from https://brew.sh)',
      skipped: true,
    })
    assert.match(noBrewLogger.logs[0] ?? '', /skipped: brew is not installed/u)
  })

  it('fails loud on tap resolve, empty repo dir, fetch, checkout, and bundle errors', async t => {
    const repoRoot = makeTempRepoWithBrewfile(t, 'brew "git"\n')
    const corePin = BREW_TAP_PINS.find(
      pin => pin.tap === 'Homebrew/homebrew-core',
    )!

    const cases: Array<{
      expectedReason: string
      expectedFail: RegExp
      handler: (command: string, args: readonly string[]) => RunCommandResult
    }> = [
      {
        expectedFail: /could not resolve the local tap checkout/u,
        expectedReason: `tap pin failed for ${corePin.tap}`,
        handler: (command, args) =>
          command === 'brew' && args[0] === '--repository'
            ? { exitCode: 1, stderr: 'err', stdout: '' }
            : { exitCode: 0, stderr: '', stdout: '' },
      },
      {
        expectedFail: /could not resolve the local tap checkout/u,
        expectedReason: `tap pin failed for ${corePin.tap}`,
        handler: (command, args) =>
          command === 'brew' && args[0] === '--repository'
            ? { exitCode: 0, stderr: '', stdout: '   \n' }
            : { exitCode: 0, stderr: '', stdout: '' },
      },
      {
        expectedFail: /could not fetch the pinned commit/u,
        expectedReason: `tap pin failed for ${corePin.tap}`,
        handler: (command, args) => {
          if (command === 'brew' && args[0] === '--repository') {
            return { exitCode: 0, stderr: '', stdout: '/opt/homebrew/core\n' }
          }
          if (command === 'git' && args[2] === 'fetch') {
            return { exitCode: 128, stderr: 'fetch failed', stdout: '' }
          }
          return { exitCode: 0, stderr: '', stdout: '' }
        },
      },
      {
        expectedFail: /could not check out the pinned commit/u,
        expectedReason: `tap pin failed for ${corePin.tap}`,
        handler: (command, args) => {
          if (command === 'brew' && args[0] === '--repository') {
            return { exitCode: 0, stderr: '', stdout: '/opt/homebrew/core\n' }
          }
          if (command === 'git' && args[2] === 'checkout') {
            return { exitCode: 1, stderr: 'dirty tree', stdout: '' }
          }
          return { exitCode: 0, stderr: '', stdout: '' }
        },
      },
      {
        expectedFail: /brew bundle install failed/u,
        expectedReason: 'brew bundle failed',
        handler: (command, args) => {
          if (command === 'brew' && args[0] === '--repository') {
            return { exitCode: 0, stderr: '', stdout: '/opt/homebrew/core\n' }
          }
          if (command === 'brew' && args[0] === 'bundle') {
            return { exitCode: 1, stderr: 'bundle failed', stdout: '' }
          }
          return { exitCode: 0, stderr: '', stdout: '' }
        },
      },
    ]

    for (const testCase of cases) {
      const { fails, logger } = createMockLogger()
      const res = await setupBrew({
        commandExists: () => true,
        logger,
        platform: 'darwin',
        repoRoot,
        runCommand: async (command, args) => testCase.handler(command, args),
      })
      assert.deepEqual(res, {
        ok: false,
        reason: testCase.expectedReason,
        skipped: false,
      })
      assert.equal(fails.length, 1)
      assert.match(fails[0]!, testCase.expectedFail)
    }
  })

  it('pins core (and cask when declared) taps and runs brew bundle install with HOMEBREW_NO_INSTALL_FROM_API=1', async t => {
    const coreRepo = makeTempRepoWithBrewfile(t, 'brew "git"\n')
    const recorded: Array<{
      args: readonly string[]
      command: string
      options: RunCommandOptions | undefined
    }> = []
    const runCommand: RunCommand = async (command, args, options) => {
      recorded.push({ args, command, options })
      if (command === 'brew' && args[0] === '--repository') {
        return { exitCode: 0, stderr: '', stdout: `/taps/${args[1]}\n` }
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    }

    const coreLogger = createMockLogger()
    const coreRes = await setupBrew({
      commandExists: () => true,
      logger: coreLogger.logger,
      platform: 'darwin',
      repoRoot: coreRepo,
      runCommand,
    })
    assert.deepEqual(coreRes, { ok: true, skipped: false })
    assert.equal(coreLogger.fails.length, 0)
    assert.equal(recorded.length, 5)
    assert.equal(
      recorded[4]!.options?.env?.['HOMEBREW_NO_INSTALL_FROM_API'],
      '1',
    )
    assert.deepEqual(recorded[4]!.args, [
      'bundle',
      'install',
      '--no-upgrade',
      `--file=${path.join(coreRepo, '.config', 'repo', 'Brewfile')}`,
    ])

    const caskRepo = makeTempRepoWithBrewfile(t, 'brew "git"\ncask "iterm2"\n')
    recorded.length = 0
    const caskLogger = createMockLogger()
    const caskRes = await setupBrew({
      commandExists: () => true,
      logger: caskLogger.logger,
      platform: 'linux',
      repoRoot: caskRepo,
      runCommand,
    })
    assert.deepEqual(caskRes, { ok: true, skipped: false })
    // 2 taps * 4 commands + 1 brew bundle install = 9
    assert.equal(recorded.length, 9)
    assert.deepEqual(recorded[0]!.args, ['tap', 'homebrew/cask'])
    assert.deepEqual(recorded[4]!.args, ['tap', 'homebrew/core'])
  })

  it('executes CLI entrypoint for --describe, ok exit 0, and failure exit 1', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /pinned Homebrew bundle/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-brew-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoDir = path.join(dir, 'repo')
    mkdirSync(path.join(repoDir, '.config', 'repo'), { recursive: true })
    writeFileSync(
      path.join(repoDir, '.config', 'repo', 'Brewfile'),
      'brew "git"\n',
      'utf8',
    )

    const ecoMock = path.join(dir, 'mock-ecosystems.mjs')
    const preload = path.join(dir, 'preload.mjs')
    const realEcoUrl = pathToFileURL(
      fileURLToPath(
        new URL(
          '../../../../.vowen/scripts/setup/ecosystems.mts',
          import.meta.url,
        ),
      ),
    ).href

    writeFileSync(
      ecoMock,
      `import { skipResult } from ${JSON.stringify(realEcoUrl)}
export { skipResult }
export function resolveEcosystemOptions() {
  const failBundle = process.env.MOCK_BREW_FAIL === '1'
  return {
    commandExists: async () => true,
    logger: {
      log(msg) { process.stdout.write(msg + '\\n') },
      fail(msg) { process.stderr.write(msg + '\\n') },
    },
    platform: 'darwin',
    repoRoot: ${JSON.stringify(repoDir)},
    runCommand: async (cmd, args) => {
      if (cmd === 'brew' && args[0] === '--repository') {
        return { exitCode: 0, stdout: '/tmp/tap\\n', stderr: '' }
      }
      if (failBundle && cmd === 'brew' && args[0] === 'bundle') {
        return { exitCode: 1, stdout: '', stderr: 'failed' }
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  }
}
`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/brew.mts') && specifier === './ecosystems.mts') {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(ecoMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_BREW_FAIL: '0' },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)
    assert.match(okRun.stdout, /pinned Homebrew bundle installed\./u)

    const failRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_BREW_FAIL: '1' },
      },
    )
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /brew bundle install failed/u)
  })
})

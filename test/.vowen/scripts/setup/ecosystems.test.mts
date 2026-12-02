import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { describe, it, mock } from 'node:test'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'

const MOCK_KEY = Symbol.for('vowen.test.ecosystemsMocks')
const mockState = {
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ecosystems-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ecosystemsMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/ecosystems.mts') &&
      specifier === '../constants/platform.mts'
    ) {
      return { shortCircuit: true, url: 'mock:ecosystems-platform' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  defaultCommandExists,
  defaultRunCommand,
  resolveEcosystemOptions,
  skipResult,
} = await import('../../../../.vowen/scripts/setup/ecosystems.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function withEnv(
  t: { after: (fn: () => void) => void },
  overrides: Record<string, string | undefined>,
): void {
  const prev = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    prev.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of prev) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

describe('ecosystems.mts', () => {
  it('resolves default and overridden ecosystem options', () => {
    const defaults = resolveEcosystemOptions()
    assert.equal(defaults.commandExists, defaultCommandExists)
    assert.equal(defaults.runCommand, defaultRunCommand)
    assert.equal(defaults.platform, process.platform)
    assert.ok(defaults.repoRoot.length > 0)
    assert.equal(typeof defaults.logger.log, 'function')

    const customLogger = { log() {} } as unknown as Logger
    const customCommandExists = () => true
    const customRunCommand = async () => ({
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    const resolved = resolveEcosystemOptions({
      commandExists: customCommandExists,
      logger: customLogger,
      platform: 'linux',
      repoRoot: '/tmp/custom-repo',
      runCommand: customRunCommand,
    })
    assert.equal(resolved.commandExists, customCommandExists)
    assert.equal(resolved.logger, customLogger)
    assert.equal(resolved.platform, 'linux')
    assert.equal(resolved.repoRoot, '/tmp/custom-repo')
    assert.equal(resolved.runCommand, customRunCommand)
  })

  it('runs commands via defaultRunCommand in normal, silent, and error modes', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-eco-run-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const outMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const errMock = mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )
    t.after(() => {
      outMock.mock.restore()
      errMock.mock.restore()
    })

    const okRes = await defaultRunCommand(
      process.execPath,
      [
        '-e',
        'process.stdout.write("hello:" + (process.env.TEST_ENV_VAR || "")); process.stderr.write("warn");',
      ],
      { cwd: dir, env: { ...process.env, TEST_ENV_VAR: '1' } },
    )
    assert.deepEqual(okRes, { exitCode: 0, stderr: 'warn', stdout: 'hello:1' })
    assert.ok(stdoutChunks.join('').includes('hello:1'))
    assert.ok(stderrChunks.join('').includes('warn'))

    stdoutChunks.length = 0
    stderrChunks.length = 0

    const silentOk = await defaultRunCommand(
      process.execPath,
      [
        '-e',
        'process.stdout.write("quiet-out"); process.stderr.write("quiet-err");',
      ],
      { silent: true },
    )
    assert.deepEqual(silentOk, {
      exitCode: 0,
      stderr: 'quiet-err',
      stdout: 'quiet-out',
    })
    assert.equal(stdoutChunks.length, 0)
    assert.equal(stderrChunks.length, 0)

    const failRes = await defaultRunCommand(process.execPath, [
      '-e',
      'process.stdout.write("fail-out"); process.stderr.write("fail-err"); process.exit(3);',
    ])
    assert.deepEqual(failRes, {
      exitCode: 3,
      stderr: 'fail-err',
      stdout: 'fail-out',
    })
    assert.ok(stdoutChunks.join('').includes('fail-out'))
    assert.ok(stderrChunks.join('').includes('fail-err'))

    stdoutChunks.length = 0
    stderrChunks.length = 0

    const silentFail = await defaultRunCommand(
      process.execPath,
      [
        '-e',
        'process.stdout.write("sf-out"); process.stderr.write("sf-err"); process.exit(4);',
      ],
      { silent: true },
    )
    assert.deepEqual(silentFail, {
      exitCode: 4,
      stderr: 'sf-err',
      stdout: 'sf-out',
    })
    assert.equal(stdoutChunks.length, 0)
    assert.equal(stderrChunks.length, 0)

    const missingRes = await defaultRunCommand(
      '__vowen_missing_command_for_test__',
      [],
      { silent: true },
    )
    assert.notEqual(missingRes.exitCode, 0)
  })

  it('probes PATH in defaultCommandExists for POSIX and win32 PATHEXT branches', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-eco-path-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    t.after(() => {
      mockState.win32 = false
    })

    const binDir = path.join(dir, 'bin')
    mkdirSync(binDir, { recursive: true })
    const nonExec = path.join(binDir, 'not-exec')
    writeFileSync(nonExec, '#!/bin/sh\n', 'utf8')
    chmodSync(nonExec, 0o644)

    const execTool = path.join(binDir, 'my-tool')
    writeFileSync(execTool, '#!/bin/sh\n', 'utf8')
    chmodSync(execTool, 0o755)

    const winTool = path.join(binDir, 'win-tool.CMD')
    writeFileSync(winTool, '@echo off\n', 'utf8')
    chmodSync(winTool, 0o755)

    const defaultWinTool = path.join(binDir, 'default-win.EXE')
    writeFileSync(defaultWinTool, '', 'utf8')
    chmodSync(defaultWinTool, 0o755)

    withEnv(t, { PATHEXT: '.CMD;.BAT', PATH: undefined })
    assert.equal(defaultCommandExists('my-tool'), false)

    process.env['PATH'] = ''
    assert.equal(defaultCommandExists('my-tool'), false)

    process.env['PATH'] =
      `${path.delimiter}${path.join(dir, 'missing')}${path.delimiter}${binDir}${path.delimiter}`
    assert.equal(defaultCommandExists('not-exec'), false)
    assert.equal(defaultCommandExists('my-tool'), true)
    assert.equal(defaultCommandExists('absent-tool'), false)

    mockState.win32 = true
    assert.equal(defaultCommandExists('win-tool'), true)

    delete process.env['PATHEXT']
    assert.equal(defaultCommandExists('default-win'), true)
    assert.equal(defaultCommandExists('absent-win'), false)
  })

  it('logs skip reason and returns ok skipped result in skipResult', () => {
    const logged: string[] = []
    const stepLogger = {
      log(message: string) {
        logged.push(message)
      },
    } as unknown as Logger

    const result = skipResult(stepLogger, 'setup:go', 'no first-party go.mod')
    assert.deepEqual(result, {
      ok: true,
      reason: 'no first-party go.mod',
      skipped: true,
    })
    assert.deepEqual(logged, ['setup:go — skipped: no first-party go.mod'])
  })
})

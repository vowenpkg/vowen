import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnCall {
  args: string[]
  cmd: string
  options: unknown
}

interface SpawnResult {
  error?: Error
  status: number | null
  stderr?: string | null
  stdout?: string | null
}

const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-snap-wired-'))
writeFileSync(path.join(tmpRepo, '.node-version'), '22.14.0\n', 'utf8')

const MOCK_KEY = Symbol.for('vowen.test.hookSnapshotIsWired')
const mockState = {
  buildScriptPath: path.join(tmpRepo, '.vowen/scripts/build/hook-snapshot.mts'),
  ci: false,
  fails: [] as string[],
  hookIndexPath: path.join(tmpRepo, '.claude/hooks/vowen/_dist/index.cjs'),
  logs: [] as string[],
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{ fn: () => number; meta: ScriptMeta }>,
  settingsPath: path.join(tmpRepo, '.claude/settings.json'),
  snapshotBundlePath: path.join(
    tmpRepo,
    '.claude/hooks/vowen/_dist/snapshot.cjs',
  ),
  spawnCalls: [] as SpawnCall[],
  spawnHandler: ((_cmd: string, _args: string[]) => ({
    status: 0,
    stderr: '',
    stdout: '',
  })) as (cmd: string, args: string[], options: unknown) => SpawnResult,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/hook-snapshot-is-wired.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hs-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookSnapshotIsWired')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:hs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookSnapshotIsWired')]
          export const REPO_ROOT = s.repoRoot
          export const SNAPSHOT_BUNDLE_PATH = s.snapshotBundlePath
          export const VOWEN_HOOK_INDEX_PATH = s.hookIndexPath
        `,
      }
    }
    if (url === 'mock:hs-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { rmSync } from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.hookSnapshotIsWired')]
          export function isCI() { return s.ci }
          export function safeDeleteSync(target) {
            rmSync(target, { force: true, recursive: true })
          }
        `,
      }
    }
    if (url === 'mock:hs-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookSnapshotIsWired')]
          export function spawnSync(cmd, args, options) {
            s.spawnCalls.push({ cmd, args: [...args], options })
            return s.spawnHandler(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:hs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:hs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookSnapshotIsWired')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:hs-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:hs-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:hs-utils' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:hs-child-process' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:hs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:hs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  dispatch,
  isFreshSnapshotCheckout,
  main,
  outcomesMatch,
  settingsRoutesToSnapshot,
  verifySnapshotBootsWithParity,
} = await import('../../../../.vowen/scripts/check/hook-snapshot-is-wired.mts')

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function setupInfra(
  options: { bundle?: boolean; settings?: string } = {},
): void {
  writeFile(mockState.buildScriptPath, '// build script\n')
  writeFile(mockState.hookIndexPath, '// hook index\n')
  if (options.bundle) {
    writeFile(mockState.snapshotBundlePath, '// snapshot bundle\n')
  }
  if (options.settings !== undefined) {
    writeFile(mockState.settingsPath, options.settings)
  }
}

function writeBlobOnBuild(cmd: string, args: string[]): boolean {
  if (cmd === 'mise' && args.includes('--build-snapshot')) {
    const idx = args.indexOf('--snapshot-blob')
    const blobPath = args[idx + 1]!
    writeFileSync(blobPath, 'blob-bytes', 'utf8')
    return true
  }
  return false
}

afterEach(() => {
  mockState.ci = false
  mockState.fails = []
  mockState.logs = []
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: '' })
  rmSync(path.join(tmpRepo, '.claude'), { force: true, recursive: true })
  rmSync(path.join(tmpRepo, '.vowen'), { force: true, recursive: true })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tmpRepo, { force: true, recursive: true })
})

describe('pure helpers', () => {
  it('dispatch combines stdout and stderr and handles nullish outputs', () => {
    mockState.spawnHandler = () => ({
      status: 0,
      stderr: 'err',
      stdout: 'out:',
    })
    assert.deepEqual(dispatch(['vowen-hook-snapshot', 'PreToolUse'], '{}'), {
      code: 0,
      out: 'out:err',
    })
    assert.equal(mockState.spawnCalls[0]!.cmd, 'vowen-hook-snapshot')
    assert.deepEqual(mockState.spawnCalls[0]!.args, ['PreToolUse'])

    mockState.spawnHandler = () => ({
      status: null,
      stderr: null,
      stdout: undefined,
    })
    assert.deepEqual(dispatch(['cmd'], 'payload'), { code: null, out: '' })
  })

  it('outcomesMatch compares both status code and output', () => {
    assert.equal(
      outcomesMatch({ code: 0, out: 'ok' }, { code: 0, out: 'ok' }),
      true,
    )
    assert.equal(
      outcomesMatch({ code: 1, out: 'ok' }, { code: 0, out: 'ok' }),
      false,
    )
    assert.equal(
      outcomesMatch({ code: 0, out: 'a' }, { code: 0, out: 'b' }),
      false,
    )
  })

  it('settingsRoutesToSnapshot detects snapshot wrapper events', () => {
    assert.equal(
      settingsRoutesToSnapshot('{"command":"vowen-hook-snapshot PreToolUse"}'),
      true,
    )
    assert.equal(
      settingsRoutesToSnapshot('{"command":"vowen-hook-snapshot Stop"}'),
      true,
    )
    assert.equal(
      settingsRoutesToSnapshot('{"command":"node index.cjs PreToolUse"}'),
      false,
    )
  })

  it('isFreshSnapshotCheckout identifies un-opted checkouts and CI', () => {
    assert.equal(
      isFreshSnapshotCheckout({
        hasSnapshotBundle: true,
        isCI: true,
        wiredToSnapshot: false,
      }),
      false,
    )
    assert.equal(
      isFreshSnapshotCheckout({
        hasSnapshotBundle: false,
        isCI: true,
        wiredToSnapshot: true,
      }),
      true,
    )
    assert.equal(
      isFreshSnapshotCheckout({
        hasSnapshotBundle: false,
        isCI: false,
        wiredToSnapshot: false,
      }),
      true,
    )
    assert.equal(
      isFreshSnapshotCheckout({
        hasSnapshotBundle: false,
        isCI: false,
        wiredToSnapshot: true,
      }),
      false,
    )
  })
})

describe('verifySnapshotBootsWithParity', () => {
  it('fails when --build-snapshot exits non-zero with and without stderr', () => {
    mockState.spawnHandler = () => ({
      status: 2,
      stderr: '  hostile module  ',
      stdout: '',
    })
    assert.equal(verifySnapshotBootsWithParity(), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /--build-snapshot exit 2/)
    assert.match(mockState.fails[0]!, /hostile module/)

    mockState.fails = []
    mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: '' })
    assert.equal(verifySnapshotBootsWithParity(), 1)
    assert.match(mockState.fails[0]!, /--build-snapshot exit 0/)
  })

  it('fails when snapshot dispatch diverges from baseline (with and without output)', () => {
    mockState.spawnHandler = (cmd, args) => {
      if (writeBlobOnBuild(cmd, args)) {
        return { status: 0, stderr: '', stdout: '' }
      }
      if (cmd === 'vowen-hook-snapshot') {
        return { status: 0, stderr: '', stdout: 'snap-out' }
      }
      return { status: 2, stderr: '', stdout: '' }
    }
    assert.equal(verifySnapshotBootsWithParity(), 1)
    assert.match(mockState.fails[0]!, /snapshot dispatch DIVERGED/)
    assert.match(mockState.fails[0]!, /snap-out/)
    assert.match(mockState.fails[0]!, /\(no output\)/)

    mockState.fails = []
    mockState.spawnHandler = (cmd, args) => {
      if (writeBlobOnBuild(cmd, args)) {
        return { status: 0, stderr: '', stdout: '' }
      }
      if (cmd === 'vowen-hook-snapshot') {
        return { status: 0, stderr: '', stdout: '' }
      }
      return { status: 0, stderr: '', stdout: 'base-out' }
    }
    assert.equal(verifySnapshotBootsWithParity(), 1)
    assert.match(mockState.fails[0]!, /\(no output\)/)
    assert.match(mockState.fails[0]!, /base-out/)
  })

  it('returns 0 when snapshot builds and every probe matches baseline', () => {
    mockState.spawnHandler = (cmd, args) => {
      writeBlobOnBuild(cmd, args)
      return { status: 0, stderr: '', stdout: 'identical' }
    }
    assert.equal(verifySnapshotBootsWithParity(), 0)
    assert.equal(mockState.fails.length, 0)
    // 1 build + 5 probes * 2 dispatches = 11 calls
    assert.equal(mockState.spawnCalls.length, 11)
  })
})

describe('main and entrypoint', () => {
  it('registers SCRIPT_META with runMain at import time', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]!.meta.describe, /hook V8 snapshot/)
  })

  it('skips when snapshot infra is absent', () => {
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.match(mockState.logs[0]!, /no snapshot infra/)

    mockState.logs = []
    writeFile(mockState.buildScriptPath, '// build script\n')
    assert.equal(main(), 0)
    assert.match(mockState.logs[0]!, /no snapshot infra/)
  })

  it('skips on fresh checkout without bundle or snapshot wiring (including missing settings)', () => {
    setupInfra()
    assert.equal(main(), 0)
    assert.match(mockState.logs[0]!, /fresh checkout/)

    mockState.logs = []
    setupInfra({ settings: '{"hooks":{}}' })
    assert.equal(main(), 0)
    assert.match(mockState.logs[0]!, /fresh checkout/)
  })

  it('fails when wired to snapshot but snapshot bundle is missing', () => {
    setupInfra({
      bundle: false,
      settings: '{"command":"vowen-hook-snapshot PreToolUse"}',
    })
    assert.equal(main(), 1)
    assert.match(mockState.fails[0]!, /snapshot bundle missing/)
  })

  it('propagates parity failure from verifySnapshotBootsWithParity', () => {
    setupInfra({
      bundle: true,
      settings: '{"command":"vowen-hook-snapshot PreToolUse"}',
    })
    mockState.spawnHandler = () => ({ status: 1, stderr: 'boom', stdout: '' })
    assert.equal(main(), 1)
    assert.match(mockState.fails[0]!, /BAILED to build/)
  })

  it('nudges operator when bundle works but settings still use baseline', () => {
    setupInfra({
      bundle: true,
      settings: '{"command":"node index.cjs PreToolUse"}',
    })
    mockState.spawnHandler = (cmd, args) => {
      writeBlobOnBuild(cmd, args)
      return { status: 0, stderr: '', stdout: 'ok' }
    }
    assert.equal(main(), 0)
    assert.match(mockState.logs[0]!, /on the compile-cache BASELINE/)
  })

  it('fails when wired wrapper probe errors, exits non-zero, or lacks marker', () => {
    setupInfra({
      bundle: true,
      settings: '{"command":"vowen-hook-snapshot PreToolUse"}',
    })

    mockState.spawnHandler = (cmd, args) => {
      writeBlobOnBuild(cmd, args)
      if (cmd === 'vowen-hook-snapshot' && args[0] === 'VOWEN_SNAPSHOT_PROBE') {
        return { error: new Error('enoent'), status: null, stdout: '' }
      }
      return { status: 0, stderr: '', stdout: 'ok' }
    }
    assert.equal(main(), 1)
    assert.match(mockState.fails[0]!, /wrapper cannot load its snapshot/)

    mockState.fails = []
    mockState.spawnHandler = (cmd, args) => {
      writeBlobOnBuild(cmd, args)
      if (cmd === 'vowen-hook-snapshot' && args[0] === 'VOWEN_SNAPSHOT_PROBE') {
        return { status: 1, stdout: 'VOWEN_SNAPSHOT_OK' }
      }
      return { status: 0, stderr: '', stdout: 'ok' }
    }
    assert.equal(main(), 1)

    mockState.fails = []
    mockState.spawnHandler = (cmd, args) => {
      writeBlobOnBuild(cmd, args)
      if (cmd === 'vowen-hook-snapshot' && args[0] === 'VOWEN_SNAPSHOT_PROBE') {
        return { status: 0, stdout: 'WRONG_OUTPUT' }
      }
      return { status: 0, stderr: '', stdout: 'ok' }
    }
    assert.equal(main(), 1)
  })

  it('succeeds when snapshot is wired, builds, boots with parity, and probe passes', () => {
    setupInfra({
      bundle: true,
      settings: '{"command":"vowen-hook-snapshot SessionStart"}',
    })
    mockState.spawnHandler = (cmd, args) => {
      writeBlobOnBuild(cmd, args)
      if (cmd === 'vowen-hook-snapshot' && args[0] === 'VOWEN_SNAPSHOT_PROBE') {
        return { status: 0, stdout: 'VOWEN_SNAPSHOT_OK\n' }
      }
      return { status: 0, stderr: '', stdout: 'ok' }
    }
    assert.equal(main(), 0)
    assert.match(mockState.logs[0]!, /hook V8 snapshot is WIRED/)
  })
})

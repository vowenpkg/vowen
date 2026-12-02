import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnResult {
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface PathToolsMockState {
  debugCalls: Array<{ args: unknown[]; namespace: string }>
  logs: Array<{ level: string; message: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnCalls: Array<{ args: readonly string[]; cmd: string; options: unknown }>
  spawnHandler: (
    cmd: string,
    args: readonly string[],
    options: unknown,
  ) => SpawnResult
}

const MOCK_KEY = Symbol.for('vowen.test.pathToolsAreAtPinnedVersion')
const initialRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-path-tools-init-'),
)
const state: PathToolsMockState = {
  debugCalls: [],
  logs: [],
  repoRoot: initialRepoRoot,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 1 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/path-tools-are-at-pinned-version.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?path-tools-mock=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathToolsAreAtPinnedVersion')]
          const logger = {
            error: message => s.logs.push({ level: 'error', message }),
            fail: message => s.logs.push({ level: 'fail', message }),
            info: message => s.logs.push({ level: 'info', message }),
            log: message => s.logs.push({ level: 'log', message }),
            warn: message => s.logs.push({ level: 'warn', message }),
          }
          export function getScriptLogger() { return logger }
          export function scriptStdio(stdio) { return stdio }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathToolsAreAtPinnedVersion')]
          export function debugNs(namespace, ...args) {
            s.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathToolsAreAtPinnedVersion')]
          export function spawnSync(cmd, args, options) {
            s.spawnCalls.push({ cmd, args, options })
            return s.spawnHandler(cmd, args, options)
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathToolsAreAtPinnedVersion')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathToolsAreAtPinnedVersion')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === CHILD_PROCESS_URL ||
        resolved.url === PATHS_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  BREW_UPGRADABLE,
  findBelowFloor,
  floorFromPin,
  main,
  pathToolPins,
  pathToolVersion,
  planBrewFix,
  runBrewFix,
} =
  await import('../../../../.vowen/scripts/check/path-tools-are-at-pinned-version.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-path-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

afterEach(() => {
  state.debugCalls.length = 0
  state.logs.length = 0
  state.spawnCalls.length = 0
  state.spawnHandler = () => ({ status: 1 })
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  hooks.deregister()
  rmSync(initialRepoRoot, { recursive: true, force: true })
})

describe('path-tools-are-at-pinned-version', () => {
  it('floorFromPin normalizes bare pins and ranges and rejects unparseable strings', () => {
    assert.equal(floorFromPin('11.8.0'), '11.8.0')
    assert.equal(floorFromPin('>=24.0.0'), '24.0.0')
    assert.equal(floorFromPin('^11.8.0'), '11.8.0')
    assert.equal(floorFromPin('not-a-version'), undefined)
  })

  it('pathToolPins reads node, pnpm, and uv pins while skipping missing, invalid, non-string, or escaped files', t => {
    const repoRoot = makeTempRepo(t)
    assert.deepEqual(pathToolPins(repoRoot), [])

    writeFile(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({
        engines: { node: '>=24.0.0', pnpm: '^11.8.0' },
      }),
    )
    writeFile(
      path.join(repoRoot, '.vowen/scripts/setup/external-tools.json'),
      JSON.stringify({
        tools: { uv: { version: '0.9.26' } },
      }),
    )
    assert.deepEqual(pathToolPins(repoRoot), [
      { bin: 'node', floor: '24.0.0', source: 'package.json engines.node' },
      { bin: 'pnpm', floor: '11.8.0', source: 'package.json engines.pnpm' },
      {
        bin: 'uv',
        floor: '0.9.26',
        source: '.vowen/scripts/setup/external-tools.json tools.uv.version',
      },
    ])

    // Unparseable JSON and invalid/non-string fields are skipped gracefully.
    const badRepo = makeTempRepo(t)
    writeFile(path.join(badRepo, 'package.json'), '{not-json')
    writeFile(
      path.join(badRepo, '.vowen/scripts/setup/external-tools.json'),
      JSON.stringify({ tools: { uv: { version: 'bad' } } }),
    )
    assert.deepEqual(pathToolPins(badRepo), [])

    // Symlink pointing outside repoRoot fails repositoryContainsTarget.
    const outsideDir = makeTempRepo(t)
    const outsidePkg = path.join(outsideDir, 'package.json')
    writeFile(outsidePkg, JSON.stringify({ engines: { node: '>=24.0.0' } }))
    const symlinkRepo = makeTempRepo(t)
    symlinkSync(outsidePkg, path.join(symlinkRepo, 'package.json'))
    writeFile(
      path.join(symlinkRepo, '.vowen/scripts/setup/external-tools.json'),
      JSON.stringify({ tools: { uv: { version: 42 } } }),
    )
    assert.deepEqual(pathToolPins(symlinkRepo), [])

    const unparseablePinsRepo = makeTempRepo(t)
    writeFile(
      path.join(unparseablePinsRepo, 'package.json'),
      JSON.stringify({ engines: { node: 42, pnpm: 'invalid' } }),
    )
    assert.deepEqual(pathToolPins(unparseablePinsRepo), [])
  })

  it('pathToolVersion parses stdout/stderr and returns undefined on spawn error, non-zero exit, or unparseable output', () => {
    state.spawnHandler = () => {
      throw new Error('ENOENT')
    }
    assert.equal(pathToolVersion('missing-bin'), undefined)

    state.spawnHandler = () => ({ status: 1, stdout: '11.8.0\n' })
    assert.equal(pathToolVersion('pnpm'), undefined)

    state.spawnHandler = () => ({ status: 0, stdout: '11.8.0\n' })
    assert.equal(pathToolVersion('pnpm'), '11.8.0')

    state.spawnHandler = () => ({
      status: 0,
      stderr: 'uv 0.9.26 (Homebrew 2026-01-01)',
      stdout: undefined,
    })
    assert.equal(pathToolVersion('uv'), '0.9.26')

    state.spawnHandler = () => ({ status: 0, stdout: 'no version here' })
    assert.equal(pathToolVersion('node'), undefined)
  })

  it('findBelowFloor reports only present tools whose version is below floor', () => {
    const pins = [
      { bin: 'node', floor: '24.0.0', source: 'package.json engines.node' },
      { bin: 'pnpm', floor: '11.8.0', source: 'package.json engines.pnpm' },
      {
        bin: 'uv',
        floor: '0.9.26',
        source: 'external-tools.json tools.uv.version',
      },
    ]
    const resolved: Record<string, string | undefined> = {
      node: '24.1.0',
      pnpm: '11.7.0',
      uv: undefined,
    }
    assert.deepEqual(
      findBelowFloor(pins, bin => resolved[bin]),
      [
        {
          bin: 'pnpm',
          floor: '11.8.0',
          found: '11.7.0',
          source: 'package.json engines.pnpm',
        },
      ],
    )
  })

  it('planBrewFix skips non-brew-upgradable tools or missing brew, and upgrades node when brew is available', () => {
    assert.equal(BREW_UPGRADABLE.has('node'), true)
    assert.deepEqual(
      planBrewFix({
        brewAvailable: true,
        violation: {
          bin: 'pnpm',
          floor: '11.8.0',
          found: '11.7.0',
          source: 'package.json engines.pnpm',
        },
      }),
      {
        action: 'skip',
        reason:
          'pnpm is exact-pinned (racked) — reinstall the pinned version via the racked installer, not brew',
      },
    )

    assert.deepEqual(
      planBrewFix({
        brewAvailable: false,
        violation: {
          bin: 'node',
          floor: '24.0.0',
          found: '22.0.0',
          source: 'package.json engines.node',
        },
      }),
      {
        action: 'skip',
        reason: 'Homebrew (brew) is not on PATH — cannot auto-upgrade',
      },
    )

    assert.deepEqual(
      planBrewFix({
        brewAvailable: true,
        violation: {
          bin: 'node',
          floor: '24.0.0',
          found: '22.0.0',
          source: 'package.json engines.node',
        },
      }),
      { action: 'upgrade', formula: 'node' },
    )
  })

  it('runBrewFix handles unavailable brew, skipped tools, healed upgrades, and post-upgrade failures', () => {
    // 1. brew --version throws -> brewAvailable() returns false -> skipped
    state.spawnHandler = () => {
      throw new Error('brew ENOENT')
    }
    assert.equal(
      runBrewFix([
        {
          bin: 'node',
          floor: '24.0.0',
          found: '22.0.0',
          source: 'package.json engines.node',
        },
      ]),
      1,
    )
    assert.equal(state.logs[0]!.level, 'warn')
    assert.match(state.logs[0]!.message, /cannot auto-upgrade/)

    // 2. brew available, node heals to 24.5.0, pnpm is skipped
    state.logs.length = 0
    state.spawnCalls.length = 0
    state.spawnHandler = (cmd, args) => {
      if (cmd === 'brew' && args[0] === '--version') {
        return { status: 0, stdout: 'Homebrew 4.4.0\n' }
      }
      if (cmd === 'brew' && args[0] === 'upgrade') {
        return { status: 0 }
      }
      if (cmd === 'node' && args[0] === '--version') {
        return { status: 0, stdout: 'v24.5.0\n' }
      }
      return { status: 1 }
    }
    assert.equal(
      runBrewFix([
        {
          bin: 'node',
          floor: '24.0.0',
          found: '22.0.0',
          source: 'package.json engines.node',
        },
        {
          bin: 'pnpm',
          floor: '11.8.0',
          found: '11.7.0',
          source: 'package.json engines.pnpm',
        },
      ]),
      1,
    )
    assert.ok(
      state.logs.some(
        l => l.level === 'info' && l.message.includes('brew upgrade node'),
      ),
    )
    assert.ok(
      state.debugCalls.some(d =>
        String(d.args[0]).includes('node is now 24.5.0'),
      ),
    )
    assert.ok(
      state.logs.some(l => l.level === 'warn' && l.message.includes('pnpm:')),
    )

    // 3. node still below floor after brew upgrade -> reports found version
    state.logs.length = 0
    state.spawnHandler = cmd => {
      if (cmd === 'brew') {
        return { status: 0 }
      }
      return { status: 0, stdout: 'v22.1.0\n' }
    }
    assert.equal(
      runBrewFix([
        {
          bin: 'node',
          floor: '24.0.0',
          found: '22.0.0',
          source: 'package.json engines.node',
        },
      ]),
      1,
    )
    assert.equal(state.logs.at(-1)!.level, 'fail')
    assert.match(
      state.logs.at(-1)!.message,
      /node is 22\.1\.0 after brew upgrade/,
    )

    // 4. node unresolved after brew upgrade -> reports "unresolved"
    state.logs.length = 0
    state.spawnHandler = cmd => {
      if (cmd === 'brew') {
        return { status: 0 }
      }
      return { status: 1 }
    }
    assert.equal(
      runBrewFix([
        {
          bin: 'node',
          floor: '24.0.0',
          found: '22.0.0',
          source: 'package.json engines.node',
        },
      ]),
      1,
    )
    assert.match(
      state.logs.at(-1)!.message,
      /node is unresolved after brew upgrade/,
    )
  })

  it('main handles clean, --quiet, violations without --fix, and violations with --fix', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeFile(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({ engines: { node: '>=24.0.0', pnpm: '>=11.8.0' } }),
    )

    // Clean without --quiet
    state.spawnHandler = cmd =>
      cmd === 'node'
        ? { status: 0, stdout: 'v24.1.0\n' }
        : { status: 0, stdout: '11.8.0\n' }
    process.argv = ['node', 'script.mts']
    main()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.debugCalls.length, 1)

    // Clean with --quiet
    state.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(state.debugCalls.length, 0)

    // Violations without --fix
    state.spawnHandler = cmd =>
      cmd === 'node'
        ? { status: 0, stdout: 'v22.0.0\n' }
        : { status: 0, stdout: '11.7.0\n' }
    process.argv = ['node', 'script.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.logs.length, 1)
    assert.equal(state.logs[0]!.level, 'fail')
    assert.match(
      state.logs[0]!.message,
      /node: on PATH is 22\.0\.0, floor is 24\.0\.0/,
    )
    assert.match(
      state.logs[0]!.message,
      /pnpm: on PATH is 11\.7\.0, floor is 11\.8\.0/,
    )

    // Violations with --fix healing node (pnpm not on PATH)
    state.logs.length = 0
    process.exitCode = originalExitCode
    let upgraded = false
    state.spawnHandler = (cmd, args) => {
      if (cmd === 'brew' && args[0] === '--version') {
        return { status: 0 }
      }
      if (cmd === 'brew' && args[0] === 'upgrade') {
        upgraded = true
        return { status: 0 }
      }
      if (cmd === 'node') {
        return { status: 0, stdout: upgraded ? 'v24.2.0\n' : 'v22.0.0\n' }
      }
      return { status: 1 }
    }
    process.argv = ['node', 'script.mts', '--fix']
    main()
    assert.equal(process.exitCode, 0)

    // Violations with --fix failing when pnpm is below floor
    process.exitCode = originalExitCode
    state.spawnHandler = cmd =>
      cmd === 'pnpm' ? { status: 0, stdout: '11.7.0\n' } : { status: 1 }
    main()
    assert.equal(process.exitCode, 1)
  })

  it('registers CLI entrypoint with runMain when executed as main module', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /pinned version floor/)
    assert.match(meta.help, /--fix/)
    assert.equal(meta.json, 'result')

    fn()
    assert.equal(process.exitCode, originalExitCode)
  })
})

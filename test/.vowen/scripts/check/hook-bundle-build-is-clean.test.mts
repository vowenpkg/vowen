import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface HookBundleMockState {
  debugs: Array<[string, string]>
  deletedPaths: string[]
  errors: string[]
  fails: string[]
  hasHookSource: boolean
  isMain: boolean
  isWin32: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnCalls: Array<{ args: string[]; cmd: string; opts: unknown }>
  spawnHandler: (
    cmd: string,
    args: string[],
    opts: { env: Record<string, string | undefined> },
  ) => {
    error?: Error | undefined
    status: number | null
    stderr?: string | null | undefined
    stdout?: string | null | undefined
  }
  templateHooksPath: string
  vowenHooksDir: string
}

const MOCK_KEY = Symbol.for('vowen.test.hookBundleBuildIsClean')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-hook-bundle-clean-root-'),
)
const templateHooksDir = path.join(tempRoot, 'template-hooks')

const state: HookBundleMockState = {
  debugs: [],
  deletedPaths: [],
  errors: [],
  fails: [],
  hasHookSource: true,
  isMain: true,
  isWin32: false,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: (_cmd, _args, opts) => {
    const out = opts.env.VOWEN_HOOK_BUNDLE_OUT
    if (out) {
      writeFileSync(out, '// bundle', 'utf8')
    }
    return { status: 0, stdout: '', stderr: '' }
  },
  templateHooksPath: templateHooksDir,
  vowenHooksDir: path.join(tempRoot, 'live-hooks'),
}
globals[MOCK_KEY] = state

// hook-bundle-build-is-clean.mts references these identifiers without explicit imports.
const injectedGlobalNames = [
  'getScriptLogger',
  'existsSync',
  'mkdtempSync',
  'os',
  'path',
] as const
const savedGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>()
for (const name of injectedGlobalNames) {
  savedGlobalDescriptors.set(
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  )
}
globals['getScriptLogger'] = () => ({
  error: (msg: unknown) => state.errors.push(String(msg)),
  fail: (msg: unknown) => state.fails.push(String(msg)),
  log: (msg: unknown) => state.logs.push(String(msg)),
})
globals['existsSync'] = existsSync
globals['mkdtempSync'] = mkdtempSync
globals['os'] = os
globals['path'] = path

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/hook-bundle-build-is-clean.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:bundle-utils' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:bundle-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:bundle-child-process' }
      }
      if (specifier === '../build/hook-bundle.mts') {
        return { shortCircuit: true, url: 'mock:bundle-config' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:bundle-paths' }
      }
      if (specifier === '../paths/util.mts') {
        return { shortCircuit: true, url: 'mock:bundle-paths-util' }
      }
      if (specifier === '../member/vowen-source-present.mts') {
        return { shortCircuit: true, url: 'mock:bundle-source-present' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:bundle-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:bundle-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:bundle-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { rmSync } from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export function isWin32() { return s.isWin32 }
          export async function safeDelete(target) {
            s.deletedPaths.push(target)
            rmSync(target, { recursive: true, force: true })
          }
        `,
      }
    }
    if (url === 'mock:bundle-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:bundle-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export function spawnSync(cmd, args, opts) {
            s.spawnCalls.push({ cmd, args, opts })
            return s.spawnHandler(cmd, args, opts)
          }
        `,
      }
    }
    if (url === 'mock:bundle-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const ROLLDOWN_BIN = '/mock/bin/rolldown'
          export const ROLLDOWN_CONFIG = '/mock/rolldown.config.mjs'
        `,
      }
    }
    if (url === 'mock:bundle-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export const REPO_ROOT = s.repoRoot
          export const VOWEN_HOOKS_DIR = s.vowenHooksDir
        `,
      }
    }
    if (url === 'mock:bundle-paths-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export function sharedTemplateBaseClaudeHooksVowenPath() {
            return s.templateHooksPath
          }
        `,
      }
    }
    if (url === 'mock:bundle-source-present') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export function hasVowenHookSource() { return s.hasHookSource }
        `,
      }
    }
    if (url === 'mock:bundle-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')].isMain
          }
        `,
      }
    }
    if (url === 'mock:bundle-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookBundleBuildIsClean')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { hookBundleBuildWarnings, main } =
  await import('../../../../.vowen/scripts/check/hook-bundle-build-is-clean.mts')

after(() => {
  hook.deregister()
  for (const [name, desc] of savedGlobalDescriptors) {
    if (desc === undefined) {
      delete globals[name]
    } else {
      Object.defineProperty(globalThis, name, desc)
    }
  }
  rmSync(tempRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

afterEach(() => {
  state.debugs.length = 0
  state.deletedPaths.length = 0
  state.errors.length = 0
  state.fails.length = 0
  state.hasHookSource = true
  state.isWin32 = false
  state.logs.length = 0
  state.spawnCalls.length = 0
  state.spawnHandler = (_cmd, _args, opts) => {
    const out = opts.env.VOWEN_HOOK_BUNDLE_OUT
    if (out) {
      writeFileSync(out, '// bundle', 'utf8')
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  rmSync(templateHooksDir, { recursive: true, force: true })
  process.exitCode = undefined
})

async function withArgv<T>(argv: string[], fn: () => Promise<T>): Promise<T> {
  const previous = process.argv
  process.argv = ['node', 'hook-bundle-build-is-clean.mts', ...argv]
  try {
    return await fn()
  } finally {
    process.argv = previous
  }
}

describe('hook-bundle-build-is-clean', () => {
  it('hookBundleBuildWarnings extracts only matching rolldown warning lines', () => {
    assert.deepEqual(hookBundleBuildWarnings('built cleanly in 120ms\n'), [])
    const output = [
      'entry -> dist/bundle.cjs',
      '[UNRESOLVED_IMPORT] "missing-pkg" is imported by a.mts',
      'Could not resolve "./missing" from "b.mts"\r',
      'annotation that Rolldown could not interpret',
      '[CIRCULAR_DEPENDENCY] a -> b -> a',
      '[INVALID_ANNOTATION] bad pure',
      '[WARNING] generic warning',
      'done.',
    ].join('\n')
    assert.deepEqual(hookBundleBuildWarnings(output), [
      '[UNRESOLVED_IMPORT] "missing-pkg" is imported by a.mts',
      'Could not resolve "./missing" from "b.mts"',
      'annotation that Rolldown could not interpret',
      '[CIRCULAR_DEPENDENCY] a -> b -> a',
      '[INVALID_ANNOTATION] bad pure',
      '[WARNING] generic warning',
    ])
  })

  it('main returns early when bundle-only member has no hook source, honoring --quiet', async () => {
    state.hasHookSource = false
    await withArgv([], () => main())
    assert.deepEqual(state.logs, [
      '[check-hook-bundle-build-is-clean] no vowen hook source (bundle-only) — build validated at the source repo.',
    ])
    assert.equal(state.spawnCalls.length, 0)

    state.logs.length = 0
    await withArgv(['--quiet'], () => main())
    assert.deepEqual(state.logs, [])
  })

  it('main registers entrypoint and runs clean build across live and template hook roots', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    // With template dir present, builds both roots and logs debugNs
    const { mkdirSync } = await import('node:fs')
    mkdirSync(templateHooksDir, { recursive: true })
    await withArgv([], () => state.runMainCalls[0]!.fn())
    assert.equal(state.spawnCalls.length, 2)
    assert.equal(state.deletedPaths.length, 1)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[check-hook-bundle-build-is-clean] hook bundle build is warning-free.',
      ],
    ])
    assert.equal(process.exitCode, undefined)

    // With --quiet and no template dir, builds single root and suppresses debugNs
    rmSync(templateHooksDir, { recursive: true, force: true })
    state.spawnCalls.length = 0
    state.debugs.length = 0
    state.spawnHandler = (_cmd, _args, opts) => {
      writeFileSync(opts.env.VOWEN_HOOK_BUNDLE_OUT!, '// ok', 'utf8')
      return { status: 0, stdout: null, stderr: null }
    }
    await withArgv(['--quiet'], () => main())
    assert.equal(state.spawnCalls.length, 1)
    assert.deepEqual(state.debugs, [])
  })

  it('main fails with stripped ANSI warning lines when rolldown emits warnings', async () => {
    state.spawnHandler = () => ({
      status: 0,
      stdout: '',
      stderr: '\u001B[33m[UNRESOLVED_IMPORT] foo\u001B[0m\n',
    })
    await withArgv([], () => main())
    assert.equal(process.exitCode, 1)
    assert.deepEqual(state.fails, [
      '[check-hook-bundle-build-is-clean] rolldown emitted build warnings.',
    ])
    assert.deepEqual(state.errors, [
      '  [UNRESOLVED_IMPORT] foo',
      '  Fix: resolve each warning at its source and rebuild.',
    ])
    assert.equal(state.deletedPaths.length, 1)
  })

  it('main fails when rolldown exits non-zero or produces no output bundle', async () => {
    state.spawnHandler = () => ({
      status: 2,
      error: new Error('spawn ENOENT'),
      stdout: '',
      stderr: '',
    })
    await withArgv([], () => main())
    assert.equal(process.exitCode, 1)
    assert.deepEqual(state.fails, [
      '[check-hook-bundle-build-is-clean] hook bundle build failed.',
    ])
    assert.match(state.errors[0]!, /saw exit 2; wanted exit 0 and a bundle\./)
    assert.match(state.errors[1]!, /spawn ENOENT/)

    // Missing output file even with status 0 triggers failure using combined stderr/stdout
    state.fails.length = 0
    state.errors.length = 0
    process.exitCode = undefined
    state.spawnHandler = () => ({
      status: 0,
      stdout: 'silent skip',
      stderr: '',
    })
    await withArgv([], () => main())
    assert.equal(process.exitCode, 1)
    assert.match(state.errors[1]!, /silent skip/)
  })
})

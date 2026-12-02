import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncMockResult {
  status: number | null
  stdout: string | Buffer
}

interface MockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  errors: string[]
  gitSyncCalls: Array<{ args: readonly string[]; options: unknown }>
  gitSyncResult: GitSyncMockResult
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const STATE_SYMBOL = Symbol.for('vowen.test.safeDeleteTargetsAreGuarded.state')
const state: MockState = {
  debugCalls: [],
  errors: [],
  gitSyncCalls: [],
  gitSyncResult: { status: 0, stdout: '' },
  repoRoot: '/tmp/mock-safe-delete-repo',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/safe-delete-targets-are-guarded.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sdg-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:sdg-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sdg-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:sdg-git-exec' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sdg-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sdg-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:sdg-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.safeDeleteTargetsAreGuarded.state')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:sdg-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.safeDeleteTargetsAreGuarded.state')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:sdg-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.safeDeleteTargetsAreGuarded.state')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:sdg-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.safeDeleteTargetsAreGuarded.state')]
          export function gitSync(args, options) {
            s.gitSyncCalls.push({ args, options })
            return s.gitSyncResult
          }
        `,
      }
    }
    if (url === 'mock:sdg-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:sdg-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.safeDeleteTargetsAreGuarded.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectTrackedFiles,
  findRawComposedDeletes,
  formatRawDeleteViolation,
  isCommentLine,
  isScannedPath,
  main,
} =
  await import('../../../../.vowen/scripts/check/safe-delete-targets-are-guarded.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sdg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  state.debugCalls = []
  state.errors = []
  state.gitSyncCalls = []
  state.gitSyncResult = { status: 0, stdout: '' }
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = undefined
})

describe('safe-delete-targets-are-guarded', () => {
  it('registers entrypoint with runMain and metadata', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(state.runMainCalls[0]?.meta.help ?? '', /--quiet/)
  })

  it('isCommentLine detects //, /*, and * continuation lines', () => {
    assert.equal(isCommentLine('  // safeDelete(path.join(a, b))'), true)
    assert.equal(isCommentLine('/* block start'), true)
    assert.equal(isCommentLine(' * block body'), true)
    assert.equal(isCommentLine('  safeDelete(path.join(a, b))'), false)
  })

  it('isScannedPath filters by exempt suffix, extension, and prefix', () => {
    assert.equal(isScannedPath('template/.vowen/scripts/fs/strict.mts'), false)
    assert.equal(isScannedPath('scripts/helper.ts'), false)
    assert.equal(isScannedPath('src/index.mts'), false)
    assert.equal(isScannedPath('scripts/clean.mts'), true)
    assert.equal(isScannedPath('.claude/hooks/pre-tool.mjs'), true)
    assert.equal(isScannedPath('template/scripts/clean.mts'), true)
    assert.equal(isScannedPath('scripts\\win-path.mts'), true)
  })

  it('findRawComposedDeletes reports raw composed calls and ignores comments and guarded calls', () => {
    const violations = findRawComposedDeletes({
      file: 'scripts/demo.mts',
      text: [
        '// safeDelete(path.join(dir, name))',
        ' * safeDeleteSync(path.join(dir, name))',
        'strictDelete(path.join(dir, name))',
        'customSafeDelete(path.join(dir, name))',
        '  safeDelete(path.join(dir, name))',
        'safeDeleteSync( path.join(dir, name) )',
      ].join('\r\n'),
    })

    assert.deepEqual(violations, [
      {
        file: 'scripts/demo.mts',
        line: 5,
        text: 'safeDelete(path.join(dir, name))',
      },
      {
        file: 'scripts/demo.mts',
        line: 6,
        text: 'safeDeleteSync( path.join(dir, name) )',
      },
    ])
  })

  it('formatRawDeleteViolation formats file, line, saw, and fix guidance', () => {
    const formatted = formatRawDeleteViolation({
      file: 'scripts/bad.mts',
      line: 12,
      text: 'safeDelete(path.join(root, x))',
    })
    assert.match(formatted, /Where: scripts\/bad\.mts:12/)
    assert.match(formatted, /Saw:\s+safeDelete\(path\.join\(root, x\)\)/)
    assert.match(formatted, /strictDelete \/ strictDeleteSync/)
  })

  it('collectTrackedFiles parses string and Buffer outputs and returns [] on non-zero exit', () => {
    state.gitSyncResult = {
      status: 0,
      stdout: 'scripts/a.mts\0.claude\\hooks\\b.mjs\0\0',
    }
    assert.deepEqual(collectTrackedFiles('/repo'), [
      'scripts/a.mts',
      '.claude/hooks/b.mjs',
    ])
    assert.equal(state.gitSyncCalls[0]?.args[0], 'ls-files')

    state.gitSyncResult = {
      status: 0,
      stdout: Buffer.from('template/c.mts\0', 'utf8'),
    }
    assert.deepEqual(collectTrackedFiles('/repo'), ['template/c.mts'])

    state.gitSyncResult = { status: 1, stdout: 'ignored\0' }
    assert.deepEqual(collectTrackedFiles('/repo'), [])
  })

  it('main succeeds cleanly when no violations exist and honors --quiet', async t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    writeFile(
      path.join(dir, 'scripts/ok.mts'),
      'strictDelete(path.join(a, b))\n',
    )
    writeFile(
      path.join(dir, 'other/ignored.mts'),
      'safeDelete(path.join(a, b))\n',
    )

    state.gitSyncResult = {
      status: 0,
      stdout: [
        'scripts/ok.mts',
        'other/ignored.mts',
        'scripts/missing-on-disk.mts',
      ].join('\0'),
    }

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    process.argv = ['node', 'safe-delete-targets-are-guarded.mts']
    await state.runMainCalls[0]?.fn()
    assert.equal(state.errors.length, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]?.ns, 'vowen:check')
    assert.equal(process.exitCode, undefined)

    state.debugCalls = []
    process.argv = ['node', 'safe-delete-targets-are-guarded.mts', '--quiet']
    await main()
    assert.equal(state.debugCalls.length, 0)
    assert.equal(process.exitCode, undefined)
  })

  it('main logs violations and sets exitCode = 1 when raw composed deletes are found', async t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    writeFile(
      path.join(dir, '.claude/hooks/bad.mjs'),
      'safeDelete(path.join(base, leaf))\n',
    )

    state.gitSyncResult = {
      status: 0,
      stdout: '.claude/hooks/bad.mjs\0',
    }

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'safe-delete-targets-are-guarded.mts']

    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 2)
    assert.match(state.errors[0] ?? '', /1 raw composed delete target\(s\)/)
    assert.match(state.errors[1] ?? '', /\.claude\/hooks\/bad\.mjs:1/)
  })
})

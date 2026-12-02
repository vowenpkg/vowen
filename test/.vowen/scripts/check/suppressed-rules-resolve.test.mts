import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResult {
  status: number
  stdout: string | Buffer
}

interface MockState {
  debugs: Array<[string, string]>
  errors: string[]
  gitSync: (args: readonly string[], options?: unknown) => GitSyncResult
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-srr-init-'))
const MOCK_KEY = Symbol.for('vowen.test.suppressedRulesResolve')
const state: MockState = {
  debugs: [],
  errors: [],
  gitSync: () => ({ status: 0, stdout: '' }),
  isMain: true,
  repoRoot: initRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/suppressed-rules-resolve.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:srr-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:srr-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:srr-git' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:srr-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:srr-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:srr-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:srr-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.suppressedRulesResolve')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:srr-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.suppressedRulesResolve')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:srr-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.suppressedRulesResolve')]
          export function gitSync(args, options) { return s.gitSync(args, options) }
        `,
      }
    }
    if (url === 'mock:srr-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.suppressedRulesResolve')]
          export function getScriptLogger() {
            return {
              error(msg) { s.errors.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:srr-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.suppressedRulesResolve')].isMain
          }
        `,
      }
    }
    if (url === 'mock:srr-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.suppressedRulesResolve')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findInertRuleNames, knownRuleNames, main } =
  await import('../../../../.vowen/scripts/check/suppressed-rules-resolve.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-srr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initRoot, { recursive: true, force: true })
})

describe('suppressed-rules-resolve', () => {
  afterEach(() => {
    state.setRepoRoot?.(initRoot)
    state.debugs.length = 0
    state.errors.length = 0
    state.gitSync = () => ({ status: 0, stdout: '' })
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.equal(state.runMainCalls[0]!.fn(), 0)
  })

  it('collects plugin rule dirs and scanner rule names across layers', t => {
    const emptyDir = makeTempDir(t)
    assert.deepEqual(knownRuleNames(emptyDir), new Set())

    const dir = makeTempDir(t)
    mkdirSync(
      path.join(
        dir,
        'template/base/universal/.config/oxlint-plugin/vowen/rule-from-template',
      ),
      { recursive: true },
    )
    mkdirSync(path.join(dir, '.config/oxlint-plugin/vowen/rule-from-root'), {
      recursive: true,
    })
    writeFile(
      path.join(
        dir,
        'template/base/universal/.claude/hooks/vowen/_shared/suppression-rules.mts',
      ),
      "export const RULES = ['socket/scanner-template']\n",
    )
    writeFile(
      path.join(dir, '.claude/hooks/vowen/_shared/suppression-rules.mts'),
      "export const ROOT_RULES = ['socket/scanner-root']\n",
    )

    assert.deepEqual(
      knownRuleNames(dir),
      new Set([
        'rule-from-template',
        'rule-from-root',
        'scanner-template',
        'scanner-root',
      ]),
    )
  })

  it('detects only real non-JSDoc inert vowen/ suppressions in findInertRuleNames', () => {
    const known = new Set(['valid-rule'])
    const sample = [
      '/**',
      ' * Example: // oxlint-disable-next-line vowen/jsdoc-example',
      ' */',
      "const quoted = '// oxlint-disable-next-line vowen/quoted-fake'",
      '// normal comment without directive',
      '// oxlint-disable-next-line no-console, vowen/valid-rule, vowen/missing-one -- reason',
      '/* eslint-disable vowen/missing-two */',
      '# eslint-disable-line vowen/missing-three',
    ].join('\n')

    assert.deepEqual(findInertRuleNames(sample, known), [
      { line: 6, name: 'vowen/missing-one' },
      { line: 7, name: 'vowen/missing-two' },
      { line: 8, name: 'vowen/missing-three' },
    ])
  })

  it('returns 0 when git ls-files fails or all suppressions resolve', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    state.gitSync = () => ({ status: 1, stdout: '' })
    assert.equal(main(), 0)
    assert.equal(state.debugs.length, 1)

    state.debugs.length = 0
    mkdirSync(path.join(dir, '.config/oxlint-plugin/vowen/good-rule'), {
      recursive: true,
    })
    writeFile(
      path.join(dir, 'src/clean.mts'),
      '// oxlint-disable-next-line vowen/good-rule\nexport const x = 1\n',
    )
    writeFile(
      path.join(dir, 'test/ignored.mts'),
      '// oxlint-disable-next-line vowen/synthetic-test-rule\n',
    )
    writeFile(
      path.join(dir, 'types/ignored.d.ts'),
      '// oxlint-disable-next-line vowen/synthetic-dts-rule\n',
    )
    writeFile(
      path.join(dir, 'README.md'),
      '// oxlint-disable-next-line vowen/markdown-rule\n',
    )

    state.gitSync = () => ({
      status: 0,
      stdout: Buffer.from(
        [
          'src/clean.mts',
          'src/deleted-on-disk.mts',
          'test/ignored.mts',
          'types/ignored.d.ts',
          'README.md',
          '',
        ].join('\0'),
      ),
    })

    assert.equal(main(), 0)
    assert.equal(state.errors.length, 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[suppressed-rules-resolve] every suppression names one of 1 known rules.',
      ],
    ])
  })

  it('reports inert rule suppressions and returns 1', t => {
    const dir = makeTempDir(t)
    mkdirSync(path.join(dir, '.config/oxlint-plugin/vowen/real-rule'), {
      recursive: true,
    })
    writeFile(
      path.join(dir, 'src/bad.mts'),
      '// oxlint-disable-next-line vowen/typo-rule\nexport const y = 2\n',
    )
    state.setRepoRoot?.(dir)
    state.gitSync = () => ({
      status: 0,
      stdout: 'src/bad.mts\0',
    })

    assert.equal(main(), 1)
    assert.equal(state.errors.length, 1)
    assert.match(
      state.errors[0]!,
      /src\/bad\.mts:1 — `vowen\/typo-rule` is not a rule/,
    )
  })
})

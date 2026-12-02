import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { TailUsage } from '../../../../.vowen/scripts/check/_shared/literal-path-tails.mts'
import type { ChildResult } from '../../../../.vowen/scripts/process/child-process.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options: unknown,
) => Promise<Partial<ChildResult>>

interface PathsConstructedOnceMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  findDuplicateTails?:
    | ((sources: ReadonlyMap<string, string>) => TailUsage[])
    | undefined
  groups: number
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  scriptArgs: string[]
  setRepoRoot?: ((value: string) => void) | undefined
  spawn?: SpawnHandler | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.pathsAreConstructedOnce')
const state: PathsConstructedOnceMockState = {
  debugs: [],
  errors: [],
  fails: [],
  groups: 0,
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/paths-are-constructed-once.mts'),
).href
const TAILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/literal-path-tails.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:paco-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:paco-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:paco-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:paco-child-process' }
      }
      if (specifier === './_shared/literal-path-tails.mts') {
        return { shortCircuit: true, url: 'mock:paco-literal-tails' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:paco-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:paco-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:paco-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:paco-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')]
          export function getScriptArgs() { return s.scriptArgs }
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groups += 1 },
              groupEnd: () => { s.groups -= 1 },
              info: () => {},
              log: () => {},
              warn: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:paco-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:paco-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')]
          export function spawn(command, args = [], options = {}) {
            return s.spawn
              ? s.spawn(command, args, options)
              : Promise.resolve({ code: 0, signal: null, stdout: '', stderr: '' })
          }
        `,
      }
    }
    if (url === 'mock:paco-literal-tails') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realTails from ${JSON.stringify(TAILS_URL)}
          const s = globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')]
          export function findDuplicateTails(sources) {
            return s.findDuplicateTails
              ? s.findDuplicateTails(sources)
              : realTails.findDuplicateTails(sources)
          }
        `,
      }
    }
    if (url === 'mock:paco-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')].isMain
          }
        `,
      }
    }
    if (url === 'mock:paco-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreConstructedOnce')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  findDuplicateTailsByDomain,
  findPathsInheritanceFindings,
  isRepoPathsModule,
  isScannablePath,
  main,
  ownerFor,
} =
  await import('../../../../.vowen/scripts/check/paths-are-constructed-once.mts')

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-paths-constructed-once-'),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('paths-are-constructed-once', () => {
  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.fails = []
    state.findDuplicateTails = undefined
    state.groups = 0
    state.scriptArgs = []
    state.spawn = undefined
  })

  it('wires main entrypoint via runMain when executed as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.match(state.runMainCalls[0]!.meta.help, /--self-test/)
  })

  it('groups duplicate literal tails by template construction domain and sorts tails', () => {
    const sources = new Map<string, string>([
      ['src/a.mts', "path.join(r, 'zzz', 'end')"],
      ['src/b.mts', "path.join(r, 'zzz', 'end')"],
      ['src/c.mts', "path.join(r, 'aaa', 'start')"],
      ['src/d.mts', "path.join(r, 'aaa', 'start')"],
      [
        'packages/package-builder/templates/node/a.mts',
        "path.join(r, 'shared', 'dir')",
      ],
      [
        'packages/package-builder/templates/node/b.mts',
        "path.join(r, 'shared', 'dir')",
      ],
      [
        'packages/package-builder/templates/rust/a.mts',
        "path.join(r, 'shared', 'dir')",
      ],
      [
        'packages/package-builder/templates/rust/b.mts',
        "path.join(r, 'shared', 'dir')",
      ],
    ])

    const duplicates = findDuplicateTailsByDomain(sources)
    assert.deepEqual(
      duplicates.map(d => d.tail),
      ['aaa/start', 'shared/dir', 'shared/dir', 'zzz/end'],
    )
  })

  it('identifies repo paths modules and scannable paths', () => {
    assert.equal(isRepoPathsModule('scripts/paths.mts'), true)
    assert.equal(isRepoPathsModule('scripts/repo/paths.cts'), true)
    assert.equal(isRepoPathsModule('scripts/repo/sub/paths.mts'), true)
    assert.equal(isRepoPathsModule('pkg/scripts/repo/paths.mts'), true)
    assert.equal(isRepoPathsModule('scripts/repo/other.mts'), false)

    assert.equal(isScannablePath('src/index.mts'), true)
    assert.equal(isScannablePath('README.md'), false)
    assert.equal(isScannablePath('tmp/scratch.mts'), false)
    assert.equal(isScannablePath('node_modules/pkg/index.mts'), false)
    assert.equal(isScannablePath('pkg/dist/index.mts'), false)
    assert.equal(isScannablePath('pkg/_dist/index.mts'), false)
    assert.equal(isScannablePath('upstream/lib/index.mts'), false)
    assert.equal(isScannablePath('test/foo.mts'), false)
    assert.equal(isScannablePath('pkg/test/foo.mts'), false)
    assert.equal(isScannablePath('src/foo.test.mts'), false)
  })

  it('selects canonical owner module based on tail prefix', () => {
    assert.match(ownerFor('.claude/hooks/x'), /\.vowen\/scripts\/paths\.mts/)
    assert.match(ownerFor('.config/repo/x'), /\.vowen\/scripts\/paths\.mts/)
    assert.match(
      ownerFor('.github/workflows/x'),
      /\.vowen\/scripts\/paths\.mts/,
    )
    assert.match(
      ownerFor('.vowen/scripts/check/x'),
      /\.vowen\/scripts\/paths\.mts/,
    )
    assert.match(ownerFor('template/base/x'), /\.vowen\/scripts\/paths\.mts/)
    assert.match(ownerFor('src/custom/x'), /scripts\/repo\/paths\/util\.mts/)
  })

  it('validates paths module inheritance chains, missing parents, syntax errors, cycles, and multi-parent errors', () => {
    const sources = new Map<string, string>([
      ['.vowen/scripts/paths.mts', 'export const X = 1\n'],
      [
        'scripts/repo/paths.mts',
        "export * from '../../.vowen/scripts/paths.mts'\n",
      ],
      ['scripts/repo/sub/paths.mts', "export * from '../paths.mts'\n"],
      [
        'scripts/repo/missing/paths.mts',
        "export * from '../absent/paths.mts'\n",
      ],
      ['scripts/repo/bad-syntax/paths.mts', 'export * from ???\n'],
      ['scripts/repo/no-parent/paths.mts', 'export const Y = 2\n'],
      [
        'scripts/repo/two-parents/paths.mts',
        [
          "export * from '../../.vowen/scripts/paths.mts'",
          "export * from '../paths.mts'",
        ].join('\n'),
      ],
      [
        'scripts/repo/cycle-a/paths.mts',
        "export * from '../cycle-b/paths.mts'\n",
      ],
      [
        'scripts/repo/cycle-b/paths.mts',
        "export * from '../cycle-a/paths.mts'\n",
      ],
    ])

    const findings = findPathsInheritanceFindings(sources)
    assert.deepEqual(findings, [
      {
        file: 'scripts/repo/missing/paths.mts',
        reason: 'parent scripts/repo/absent/paths.mts does not resolve',
      },
      {
        file: 'scripts/repo/bad-syntax/paths.mts',
        reason: 'invalid source in scripts/repo/bad-syntax/paths.mts',
      },
      {
        file: 'scripts/repo/no-parent/paths.mts',
        reason:
          'wanted exactly one paths.mts parent, found 0 in scripts/repo/no-parent/paths.mts',
      },
      {
        file: 'scripts/repo/two-parents/paths.mts',
        reason:
          'wanted exactly one paths.mts parent, found 2 in scripts/repo/two-parents/paths.mts',
      },
      {
        file: 'scripts/repo/cycle-a/paths.mts',
        reason: 'inheritance cycle at scripts/repo/cycle-a/paths.mts',
      },
      {
        file: 'scripts/repo/cycle-b/paths.mts',
        reason: 'inheritance cycle at scripts/repo/cycle-b/paths.mts',
      },
    ])
  })

  it('runs main cleanly in normal, --quiet, and --self-test modes for non-producer repos', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeFile(path.join(root, 'src/ok.mts'), 'export const ok = 1\n')
    writeFile(path.join(root, 'src/dep0.mts'), '// dep-0\nexport const d = 1\n')

    state.spawn = async () => ({
      code: 0,
      stdout: [
        'src/ok.mts',
        'src/dep0.mts',
        'src/deleted.mts',
        'README.md',
        '',
      ].join('\0'),
    })

    // Via captured runMain callback (default getScriptArgs)
    const code1 = await (state.runMainCalls[0]!.fn() as Promise<number>)
    assert.equal(code1, 0)
    assert.deepEqual(state.debugs, [
      ['vowen:check', '[paths-are-constructed-once] no duplicate path.'],
    ])

    // Explicit --self-test without --quiet
    state.debugs = []
    const code2 = await main({ argv: ['--self-test'] })
    assert.equal(code2, 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[paths-are-constructed-once] no duplicate path. Self-test passed.',
      ],
    ])

    // --quiet with undefined stdout from spawn
    state.debugs = []
    state.spawn = async () => ({ code: 0, stdout: undefined })
    const code3 = await main({ argv: ['--quiet'] })
    assert.equal(code3, 0)
    assert.equal(state.debugs.length, 0)
  })

  it('handles producer repos, synced mirror exclusion, and failure reporting', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)

    writeFile(
      path.join(root, 'template/base/universal/.vowen/scripts/paths.mts'),
      'export const ROOT = "."\n',
    )
    writeFile(
      path.join(root, '.vowen/scripts/mirror-dup.mts'),
      "path.join(r, 'alpha', 'beta')\n",
    )
    writeFile(
      path.join(root, 'src/dup-a.mts'),
      "path.join(r, 'alpha', 'beta')\n",
    )
    writeFile(
      path.join(root, 'src/dup-b.mts'),
      "path.join(r, 'alpha', 'beta')\n",
    )
    writeFile(
      path.join(root, 'scripts/repo/paths.mts'),
      'export const BAD = 1\n',
    )

    state.spawn = async () => ({
      code: 0,
      stdout: [
        '.vowen/scripts/mirror-dup.mts',
        'src/dup-a.mts',
        'src/dup-b.mts',
        'scripts/repo/paths.mts',
      ].join('\0'),
    })

    const code = await main({ argv: [] })
    assert.equal(code, 1)
    assert.equal(state.errors.length, 1)
    assert.equal(state.groups, 0)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /scripts\/repo\/paths\.mts/)
    assert.match(state.fails[1]!, /alpha\/beta/)
    assert.doesNotMatch(state.fails[1]!, /mirror-dup\.mts/)
  })

  it('fails when --self-test probe goes undetected', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    state.spawn = async () => ({ code: 0, stdout: '' })
    state.findDuplicateTails = () => []

    const code = await main({ argv: ['--self-test'] })
    assert.equal(code, 1)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /SELF-TEST FAILED/)
  })
})

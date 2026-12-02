import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface TemplateTiersMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  groupDepth: number
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.templateTiersAreSegmented')
const state: TemplateTiersMockState = {
  debugs: [],
  errors: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/template-tiers-are-segmented.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ttas-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ttas-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:ttas-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ttas-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ttas-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:ttas-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.templateTiersAreSegmented')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:ttas-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.templateTiersAreSegmented')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
              info: () => {},
              log: () => {},
              warn: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:ttas-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.templateTiersAreSegmented')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:ttas-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.templateTiersAreSegmented')].isMain
          }
        `,
      }
    }
    if (url === 'mock:ttas-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.templateTiersAreSegmented')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { gradeTier, main, TEMPLATE_TIERS, TIER_BUCKETS } =
  await import('../../../../.vowen/scripts/check/template-tiers-are-segmented.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-template-tiers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('template-tiers-are-segmented', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs = []
    state.errors = []
    state.fails = []
    state.groupDepth = 0
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.deepEqual(TIER_BUCKETS, ['conditional', 'universal'])
    assert.deepEqual(TEMPLATE_TIERS, ['base', 'generated', 'preset'])
  })

  it('gradeTier returns undefined when tier dir is missing or unreadable as a directory', t => {
    const templateDir = makeTempDir(t)
    assert.equal(gradeTier(templateDir, 'base'), undefined)

    writeFile(path.join(templateDir, 'generated'), 'not-a-directory')
    assert.equal(gradeTier(templateDir, 'generated'), undefined)
  })

  it('gradeTier ignores buckets and .DS_Store when no loose entries exist', t => {
    const templateDir = makeTempDir(t)
    mkdirSync(path.join(templateDir, 'base/universal'), { recursive: true })
    writeFile(path.join(templateDir, 'base/.DS_Store'), '')
    assert.equal(gradeTier(templateDir, 'base'), undefined)

    mkdirSync(path.join(templateDir, 'base/conditional'), { recursive: true })
    assert.equal(gradeTier(templateDir, 'base'), undefined)
  })

  it('gradeTier reports sorted loose entries and missing buckets', t => {
    const templateDir = makeTempDir(t)
    mkdirSync(path.join(templateDir, 'base/universal'), { recursive: true })
    writeFile(path.join(templateDir, 'base/zeta.txt'), 'z')
    writeFile(path.join(templateDir, 'base/alpha.txt'), 'a')

    assert.deepEqual(gradeTier(templateDir, 'base'), {
      looseEntries: ['alpha.txt', 'zeta.txt'],
      missingBuckets: ['conditional'],
      tier: 'base',
    })

    mkdirSync(path.join(templateDir, 'base/conditional'), { recursive: true })
    assert.deepEqual(gradeTier(templateDir, 'base'), {
      looseEntries: ['alpha.txt', 'zeta.txt'],
      missingBuckets: [],
      tier: 'base',
    })
  })

  it('main succeeds when template/ does not exist, respecting --quiet', t => {
    const repoRoot = makeTempDir(t)
    state.setRepoRoot!(repoRoot)

    process.argv = ['node', 'script.mts']
    state.runMainCalls[0]!.fn()
    assert.equal(state.debugs.length, 1)
    assert.match(state.debugs[0]![1], /no template\/ here/)
    assert.equal(process.exitCode, originalExitCode)

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
  })

  it('main succeeds when all tiers are segmented, respecting --quiet', t => {
    const repoRoot = makeTempDir(t)
    mkdirSync(path.join(repoRoot, 'template/base/universal'), {
      recursive: true,
    })
    mkdirSync(path.join(repoRoot, 'template/preset/conditional'), {
      recursive: true,
    })
    state.setRepoRoot!(repoRoot)

    process.argv = ['node', 'script.mts']
    main()
    assert.equal(state.debugs.length, 1)
    assert.match(
      state.debugs[0]![1],
      /every tier splits into conditional \+ universal/,
    )

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
  })

  it('main fails with exitCode 1 and logs missing buckets and loose entries', t => {
    const repoRoot = makeTempDir(t)
    writeFile(path.join(repoRoot, 'template/base/rogue-file.txt'), 'loose')
    mkdirSync(path.join(repoRoot, 'template/preset/conditional'), {
      recursive: true,
    })
    mkdirSync(path.join(repoRoot, 'template/preset/universal'), {
      recursive: true,
    })
    writeFile(path.join(repoRoot, 'template/preset/extra.txt'), 'loose')
    state.setRepoRoot!(repoRoot)

    process.argv = ['node', 'script.mts']
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.groupDepth, 0)
    assert.equal(state.fails.length, 4)
    assert.match(state.fails[0]!, /a tier is not segmented/)
    assert.match(
      state.fails[1]!,
      /template\/base\/ is missing conditional and universal/,
    )
    assert.match(
      state.fails[2]!,
      /template\/base\/ carries 1 loose entr\(ies\): rogue-file\.txt/,
    )
    assert.match(
      state.fails[3]!,
      /template\/preset\/ carries 1 loose entr\(ies\): extra\.txt/,
    )
    assert.equal(state.errors.length, 2)
  })
})

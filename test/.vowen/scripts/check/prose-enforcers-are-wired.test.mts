import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type {
  WritingPolicy,
  WritingPolicyRule,
} from '../../../../.vowen/scripts/prose/policy/types.mts'

interface EnforcersMockState {
  errors: string[]
  infos: string[]
  isMain: boolean
  policy: WritingPolicy
  runMainCalls: Array<{ fn: () => Promise<number>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

function makeRule(
  overrides: Partial<WritingPolicyRule> = {},
): WritingPolicyRule {
  return {
    acceptance: 'accepted',
    evaluator: 'sample.mts',
    exclusions: [],
    family: 'prose',
    fixtures: {
      ids: ['pass', 'fail', 'edge'],
      state: 'implemented',
      testSuite: 'test/sample.test.mts',
    },
    id: 'rule-1',
    implementation: 'implemented',
    methods: ['deterministic'],
    owner: 'vowen',
    requirement: 'req',
    severity: 'error',
    sources: [],
    subchecks: [],
    subject: 'content',
    surfaces: ['documentation'],
    ...overrides,
  }
}

function makePolicy(rules: readonly WritingPolicyRule[]): WritingPolicy {
  return {
    id: 'vowen-writing-policy',
    name: 'Vowen writing policy',
    rules,
    sources: [],
    version: '1.0.0',
  }
}

const MOCK_KEY = Symbol.for('vowen.test.proseEnforcersAreWired')
const state: EnforcersMockState = {
  errors: [],
  infos: [],
  isMain: true,
  policy: makePolicy([]),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/prose-enforcers-are-wired.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:enforcers-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:enforcers-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:enforcers-run-main' }
      }
      if (specifier === '../prose/policy/util.mts') {
        return { shortCircuit: true, url: 'mock:enforcers-policy-util' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:enforcers-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:enforcers-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEnforcersAreWired')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              info: msg => s.infos.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:enforcers-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.proseEnforcersAreWired')].isMain
          }
        `,
      }
    }
    if (url === 'mock:enforcers-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEnforcersAreWired')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:enforcers-policy-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEnforcersAreWired')]
          export const VOWEN_WRITING_POLICY = {
            id: 'vowen-writing-policy',
            name: 'Vowen writing policy',
            version: '1.0.0',
            sources: [],
            get rules() {
              return s.policy.rules
            },
          }
        `,
      }
    }
    if (url === 'mock:enforcers-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEnforcersAreWired')]
          export let REPO_ROOT = ''
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  evaluatorModuleReferences,
  main,
  proseEnforcerWiring,
  resolveEvaluatorModule,
} =
  await import('../../../../.vowen/scripts/check/prose-enforcers-are-wired.mts')

const originalArgv = [...process.argv]

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('prose-enforcers-are-wired', () => {
  afterEach(() => {
    state.errors.length = 0
    state.infos.length = 0
    state.policy = makePolicy([])
    state.setRepoRoot?.('')
    process.argv = [...originalArgv]
  })

  it('extracts sorted unique .mts references from evaluator text', () => {
    assert.deepEqual(
      evaluatorModuleReferences(
        'Uses z/two.mts, one.mts, and again z/two.mts plus plain text',
      ),
      ['one.mts', 'z/two.mts'],
    )
    assert.deepEqual(evaluatorModuleReferences('no module references'), [])
  })

  it('resolves exact matches, unique suffix matches, and rejects ambiguous or absent modules', () => {
    const proseRoot = '/repo/.vowen/scripts/prose'
    const modules = [
      `${proseRoot}/direct.mts`,
      `${proseRoot}/nested/unique.mts`,
      `${proseRoot}/a/dup.mts`,
      `${proseRoot}/b/dup.mts`,
    ]

    assert.equal(
      resolveEvaluatorModule(proseRoot, modules, 'direct.mts'),
      `${proseRoot}/direct.mts`,
    )
    assert.equal(
      resolveEvaluatorModule(proseRoot, modules, 'unique.mts'),
      `${proseRoot}/nested/unique.mts`,
    )
    assert.equal(
      resolveEvaluatorModule(proseRoot, modules, 'dup.mts'),
      undefined,
    )
    assert.equal(
      resolveEvaluatorModule(proseRoot, modules, 'missing.mts'),
      undefined,
    )
  })

  it('evaluates planned, partial, and implemented rules across template, .vowen, and fallback roots', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-enforcers-root-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    // Empty root exercises missing proseModules directory + fallback root.
    const emptyReport = await proseEnforcerWiring({
      policy: makePolicy([
        makeRule({
          evaluator: 'missing.mts',
          fixtures: {
            ids: ['a', 'b', 'c'],
            state: 'planned',
            testSuite: 't',
          },
          id: 'r-planned',
          implementation: 'planned',
        }),
        makeRule({
          evaluator: 'no references here',
          fixtures: {
            ids: ['a', 'b', 'c'],
            state: 'planned',
            testSuite: 't',
          },
          id: 'r-partial-empty',
          implementation: 'partial',
        }),
      ]),
      repoRoot: dir,
    })

    assert.equal(emptyReport.passed, false)
    assert.equal(emptyReport.results[0]?.status, 'not-checked')
    assert.deepEqual(
      emptyReport.findings.map(f => f.code),
      [
        'missing-evaluator-module',
        'unproved-enforcer-claim',
        'unreachable-partial-enforcer',
      ],
    )

    // Populate template/base/universal/scripts/vowen/prose with valid, broken, and non-.mts files.
    const templateProse = path.join(
      dir,
      'template/base/universal/scripts/vowen/prose',
    )
    mkdirSync(path.join(templateProse, 'sub'), { recursive: true })
    writeFileSync(
      path.join(templateProse, 'good.mts'),
      'export const ok = true\n',
      'utf8',
    )
    writeFileSync(
      path.join(templateProse, 'sub/partial.mts'),
      'export const p = true\n',
      'utf8',
    )
    writeFileSync(
      path.join(templateProse, 'broken.mts'),
      'throw new Error("cannot load")\n',
      'utf8',
    )
    writeFileSync(path.join(templateProse, 'notes.md'), '# ignore\n', 'utf8')

    const report = await proseEnforcerWiring({
      policy: makePolicy([
        makeRule({
          evaluator: 'good.mts',
          id: 'r-pass',
          implementation: 'implemented',
        }),
        makeRule({
          evaluator: 'partial.mts',
          id: 'r-partial-ok',
          implementation: 'partial',
        }),
        makeRule({
          evaluator: 'broken.mts absent.mts',
          id: 'r-impl-fail',
          implementation: 'implemented',
        }),
      ]),
      repoRoot: dir,
    })

    assert.equal(report.passed, false)
    assert.equal(report.results[0]?.status, 'pass')
    assert.deepEqual(report.results[0]?.reachableModules, ['good.mts'])
    assert.equal(report.results[1]?.status, 'not-checked')
    assert.deepEqual(report.results[1]?.reachableModules, ['partial.mts'])
    assert.equal(report.results[2]?.status, 'fail')
    assert.deepEqual(
      report.findings.map(f => f.code),
      ['missing-implemented-enforcer', 'unloadable-implemented-enforcer'],
    )
  })

  it('discovers modules under .vowen/scripts/prose and scripts/vowen/prose candidates', async t => {
    const dirVowen = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-enforcers-vowen-'),
    )
    t.after(() => rmSync(dirVowen, { force: true, recursive: true }))
    const vowenProse = path.join(dirVowen, '.vowen/scripts/prose')
    mkdirSync(vowenProse, { recursive: true })
    writeFileSync(
      path.join(vowenProse, 'v.mts'),
      'export const v = 1\n',
      'utf8',
    )

    const vowenReport = await proseEnforcerWiring({
      policy: makePolicy([makeRule({ evaluator: 'v.mts', id: 'v' })]),
      repoRoot: dirVowen,
    })
    assert.equal(vowenReport.passed, true)

    const dirScripts = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-enforcers-scripts-'),
    )
    t.after(() => rmSync(dirScripts, { force: true, recursive: true }))
    const scriptsProse = path.join(dirScripts, 'scripts/vowen/prose')
    mkdirSync(scriptsProse, { recursive: true })
    writeFileSync(
      path.join(scriptsProse, 's.mts'),
      'export const s = 1\n',
      'utf8',
    )

    const scriptsReport = await proseEnforcerWiring({
      policy: makePolicy([makeRule({ evaluator: 's.mts', id: 's' })]),
      repoRoot: dirScripts,
    })
    assert.equal(scriptsReport.passed, true)
  })

  it('main returns 0 on passing policy (respecting --quiet) and 1 on failures', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-enforcers-main-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)

    const proseDir = path.join(dir, '.vowen/scripts/prose')
    mkdirSync(proseDir, { recursive: true })
    writeFileSync(path.join(proseDir, 'ok.mts'), 'export const x = 1\n', 'utf8')

    state.policy = makePolicy([
      makeRule({ evaluator: 'ok.mts', id: 'impl-ok' }),
      makeRule({
        evaluator: 'todo.mts',
        fixtures: { ids: ['a', 'b', 'c'], state: 'planned', testSuite: 't' },
        id: 'plan-ok',
        implementation: 'planned',
      }),
    ])

    process.argv = ['node', 'script.mts']
    assert.equal(await main(), 0)
    assert.deepEqual(state.infos, [
      'Prose enforcer wiring is truthful: 1 implemented; 1 planned or partial and not checked.',
    ])
    assert.deepEqual(state.errors, [])

    state.infos.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.deepEqual(state.infos, [])

    state.policy = makePolicy([
      makeRule({ evaluator: 'missing.mts', id: 'bad-rule' }),
    ])
    process.argv = ['node', 'script.mts']
    assert.equal(await main(), 1)
    assert.deepEqual(state.errors, [
      'missing-implemented-enforcer: bad-rule claims implementation but missing.mts is absent',
    ])
  })

  it('registers CLI entrypoint with runMain when executed as main module', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-enforcers-cli-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)
    state.policy = makePolicy([])
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /evaluator modules/)
    assert.equal(meta.json, 'result')
    assert.equal(await fn(), 0)
  })
})

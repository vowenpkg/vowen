import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface RosterStats {
  owners: Array<{
    owner: string
    privateCount: number
    fetchedAt: number
    ageMs: number
    fresh: boolean
  }>
}

interface MockState {
  errors: string[]
  filterLadderImpl: (
    ladder: ReadonlyArray<{ model: string }>,
  ) => ReadonlyArray<{ model: string }>
  getRosterStatsImpl: () => RosterStats
  infos: string[]
  isCI: boolean
  isInEnvImpl: (name: string) => boolean
  isRepoPublicImpl: (owner: string, repo: string) => boolean
  modelTrainsOnDataImpl: (modelId: string) => boolean
  modelsThatTrain: Set<string>
  readFileThrowsFor?: ((filePath: string) => boolean) | undefined
  readdirThrows: boolean
  repoRoot: string
  resetCalls: number
  rosterIsFreshImpl: (owner: string) => boolean
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const DEFAULT_TRAINING_MODELS = [
  'big-pickle',
  'deepseek-v4-flash-free',
  'nemotron-3-ultra-free',
  'opencode/big-pickle',
]

function defaultModelTrainsOnData(modelId: string): boolean {
  const lower = modelId.toLowerCase()
  return (
    state.modelsThatTrain.has(lower) ||
    (lower.includes('-free') && !lower.includes('free-'))
  )
}

const STATE_SYMBOL = Symbol.for(
  'vowen.test.trainingModelsRespectVisibility.state',
)
const state: MockState = {
  errors: [],
  filterLadderImpl: ladder => ladder,
  getRosterStatsImpl: () => ({
    owners: [
      {
        owner: 'example-org',
        privateCount: 5,
        fetchedAt: Date.now() - 60_000,
        ageMs: 60_000,
        fresh: true,
      },
    ],
  }),
  infos: [],
  isCI: false,
  isInEnvImpl: () => false,
  isRepoPublicImpl: (_owner, repo) => repo === 'vowen-registry',
  modelTrainsOnDataImpl: defaultModelTrainsOnData,
  modelsThatTrain: new Set(DEFAULT_TRAINING_MODELS),
  readFileThrowsFor: undefined,
  readdirThrows: false,
  repoRoot: '/tmp/mock-tmv-repo',
  resetCalls: 0,
  rosterIsFreshImpl: () => true,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/training-models-respect-visibility.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:tmv-fs' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tmv-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:tmv-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:tmv-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tmv-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tmv-run-main' }
      }
      if (specifier === '../ai/model-training-policy.mts') {
        return { shortCircuit: true, url: 'mock:tmv-policy' }
      }
      if (specifier === '../github/repo-visibility.mts') {
        return { shortCircuit: true, url: 'mock:tmv-visibility' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:tmv-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export const existsSync = (...args) => realFs.existsSync(...args)
          export const readdirSync = (...args) => {
            if (s.readdirThrows) {
              throw new Error('mock readdir failure')
            }
            return realFs.readdirSync(...args)
          }
          export const readFileSync = (filePath, ...rest) => {
            if (s.readFileThrowsFor?.(String(filePath))) {
              throw new Error('mock read failure')
            }
            return realFs.readFileSync(filePath, ...rest)
          }
        `,
      }
    }
    if (url === 'mock:tmv-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export function getScriptLogger() {
            return {
              info: msg => s.infos.push(String(msg)),
              error: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:tmv-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export const BALANCER_PROXY_RELATIVE_PATH = '.vowen/scripts/ai/balancer/proxy.mts'
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:tmv-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export const isCI = () => s.isCI
          export const isInEnv = name => s.isInEnvImpl(name)
        `,
      }
    }
    if (url === 'mock:tmv-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:tmv-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:tmv-policy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export const MODELS_THAT_TRAIN = s.modelsThatTrain
          export const modelTrainsOnData = modelId => s.modelTrainsOnDataImpl(modelId)
          export const filterLadderForTrainingPolicy = ladder => s.filterLadderImpl(ladder)
          export const resetTrainingPolicyState = () => { s.resetCalls += 1 }
        `,
      }
    }
    if (url === 'mock:tmv-visibility') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trainingModelsRespectVisibility.state')]
          export const getRosterStats = () => s.getRosterStatsImpl()
          export const isRepoPublic = (owner, repo) => s.isRepoPublicImpl(owner, repo)
          export const rosterIsFresh = owner => s.rosterIsFreshImpl(owner)
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  moduleCallsFunction,
  moduleImportSpecifiers,
  moduleImportsName,
  trainingModelsRespectVisibility,
} =
  await import('../../../../.vowen/scripts/check/training-models-respect-visibility.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tmv-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

const VALID_PROXY_SOURCE = `
import {
  extractFilePathsFromRequest,
  filterLadderForTrainingPolicy,
  recordFileAccesses,
} from '../ai/model-training-policy.mts'

export function handleRequest(req: unknown, ladder: unknown[]) {
  const paths = extractFilePathsFromRequest(req)
  recordFileAccesses(paths)
  return filterLadderForTrainingPolicy(ladder)
}
`

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  state.errors = []
  state.filterLadderImpl = ladder => ladder
  state.getRosterStatsImpl = () => ({
    owners: [
      {
        owner: 'example-org',
        privateCount: 5,
        fetchedAt: Date.now() - 60_000,
        ageMs: 60_000,
        fresh: true,
      },
    ],
  })
  state.infos = []
  state.isCI = false
  state.isInEnvImpl = () => false
  state.isRepoPublicImpl = (_owner, repo) => repo === 'vowen-registry'
  state.modelTrainsOnDataImpl = defaultModelTrainsOnData
  state.modelsThatTrain.clear()
  for (const model of DEFAULT_TRAINING_MODELS) {
    state.modelsThatTrain.add(model)
  }
  state.readFileThrowsFor = undefined
  state.readdirThrows = false
  state.resetCalls = 0
  state.rosterIsFreshImpl = () => true
  state.setRepoRoot?.('/tmp/mock-tmv-repo')
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = undefined
})

describe('training-models-respect-visibility', () => {
  it('registers entrypoint with runMain and metadata', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(
      state.runMainCalls[0]?.meta.describe ?? '',
      /training model gating/,
    )
  })

  it('AST helpers extract specifiers, detect named imports, and detect bare calls', () => {
    const src = `
      import defaultPolicy from '../ai/model-training-policy.mts'
      import {
        otherFn,
        filterLadderForTrainingPolicy,
      } from '../../nested/model-training-policy.mts'
      import { recordFileAccesses } from '../ai/model-training-policy.mts'
      import { helper } from './other.mts'

      export function run(x: unknown) {
        obj.filterLadderForTrainingPolicy(x)
        filterLadderForTrainingPolicy(x)
        filterLadderForTrainingPolicy(x)
        return helper(defaultPolicy, otherFn, recordFileAccesses)
      }
    `

    assert.deepEqual(moduleImportSpecifiers(src), [
      '../ai/model-training-policy.mts',
      '../../nested/model-training-policy.mts',
      '../ai/model-training-policy.mts',
      './other.mts',
    ])
    assert.deepEqual(moduleImportSpecifiers('export const broken = ['), [])

    assert.equal(
      moduleImportsName(
        src,
        '../ai/model-training-policy.mts',
        'filterLadderForTrainingPolicy',
      ),
      true,
    )
    assert.equal(
      moduleImportsName(
        src,
        '../ai/model-training-policy.mts',
        'missingImport',
      ),
      false,
    )
    assert.equal(
      moduleImportsName('export const broken = [', './a.mts', 'x'),
      false,
    )

    assert.equal(
      moduleCallsFunction(src, 'filterLadderForTrainingPolicy'),
      true,
    )
    assert.equal(moduleCallsFunction(src, 'recordFileAccesses'), false)
    assert.equal(moduleCallsFunction('export const broken = [', 'fn'), false)
  })

  it('passes all checks with valid proxy, sibling modules, and valid roster', async t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    const balancerDir = path.join(dir, '.vowen/scripts/ai/balancer')
    writeFile(
      path.join(balancerDir, 'proxy.mts'),
      `
        import { extractFilePathsFromRequest } from '../ai/model-training-policy.mts'
        export function entry(req: unknown) {
          return extractFilePathsFromRequest(req)
        }
      `,
    )
    writeFile(
      path.join(balancerDir, 'helpers/policy.mts'),
      `
        import {
          filterLadderForTrainingPolicy,
          recordFileAccesses,
        } from '../../ai/model-training-policy.mts'
        export function gate(paths: string[], ladder: unknown[]) {
          recordFileAccesses(paths)
          return filterLadderForTrainingPolicy(ladder)
        }
      `,
    )
    writeFile(path.join(balancerDir, 'README.md'), 'non-mts file')
    writeFile(path.join(balancerDir, 'unreadable.mts'), 'ignored')
    state.readFileThrowsFor = filePath => filePath.endsWith('unreadable.mts')

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'training-models-respect-visibility.mts']

    await state.runMainCalls[0]?.fn()
    assert.equal(state.resetCalls, 1)
    assert.equal(process.exitCode, undefined)
    assert.equal(state.errors.length, 0)
    assert.ok(
      state.infos.some(line => line.includes('all checks passed')),
      'expected all checks passed message',
    )
    assert.ok(state.infos.every(line => !line.includes('✗')))
  })

  it('supports template fallback path, readdir errors, and missing proxy skip path', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)

    // No proxy.mts anywhere -> non-balancer repo skips all 4 proxy checks.
    const skipped = trainingModelsRespectVisibility()
    assert.equal(skipped.passed, true)
    assert.equal(skipped.results.length, 9)
    assert.ok(
      skipped.results
        .slice(-4)
        .every(r => r.passed && r.message.includes('skipped')),
    )

    // Template proxy path with readdir throwing -> still reads proxy.mts cleanly.
    writeFile(
      path.join(
        dir,
        'template/base/universal/.vowen/scripts/ai/balancer/proxy.mts',
      ),
      VALID_PROXY_SOURCE,
    )
    state.readdirThrows = true
    const fromTemplate = trainingModelsRespectVisibility()
    assert.equal(fromTemplate.passed, true)
  })

  it('handles MODELS_THAT_TRAIN empty and missing model failures', () => {
    state.modelsThatTrain.clear()
    let res = trainingModelsRespectVisibility()
    assert.equal(res.passed, false)
    assert.equal(res.results[0]?.passed, false)
    assert.match(res.results[0]?.message ?? '', /set is empty/)

    state.modelsThatTrain.add('deepseek-v4-flash-free')
    res = trainingModelsRespectVisibility()
    assert.equal(res.passed, false)
    assert.match(res.results[0]?.message ?? '', /Missing expected/)
  })

  it('handles modelTrainsOnData and ladder filtering failures', () => {
    state.modelTrainsOnDataImpl = modelId =>
      modelId === 'deepseek-v4-flash-free'
        ? false
        : defaultModelTrainsOnData(modelId)
    let res = trainingModelsRespectVisibility()
    assert.equal(res.passed, false)
    assert.equal(res.results[1]?.passed, false)
    assert.match(res.results[1]?.message ?? '', /returned false, expected true/)

    state.modelTrainsOnDataImpl = modelId =>
      modelId === 'claude-opus-5' ? true : defaultModelTrainsOnData(modelId)
    res = trainingModelsRespectVisibility()
    assert.equal(res.passed, false)
    assert.equal(res.results[1]?.passed, false)
    assert.match(res.results[1]?.message ?? '', /returned true, expected false/)

    state.modelTrainsOnDataImpl = defaultModelTrainsOnData
    state.filterLadderImpl = ladder => ladder.slice(0, 2)
    res = trainingModelsRespectVisibility()
    assert.equal(res.passed, false)
    assert.equal(res.results[2]?.passed, false)
    assert.match(res.results[2]?.message ?? '', /got 2/)
  })

  it('skips roster and visibility checks when DB throws or in CI', () => {
    state.getRosterStatsImpl = () => {
      throw new Error('no db')
    }
    state.rosterIsFreshImpl = () => {
      throw new Error('no db')
    }
    let res = trainingModelsRespectVisibility()
    assert.equal(res.passed, true)
    assert.match(res.results[3]?.message ?? '', /skipped/)
    assert.match(res.results[4]?.message ?? '', /skipped/)

    state.isCI = true
    res = trainingModelsRespectVisibility()
    assert.equal(res.results.length, 7)
    assert.equal(res.passed, true)

    state.isCI = false
    state.isInEnvImpl = name => name === 'GITHUB_ACTIONS'
    res = trainingModelsRespectVisibility()
    assert.equal(res.results.length, 7)
    assert.equal(res.passed, true)
  })

  it('flags empty, missing-org, and zero-private roster entries and stale visibility', () => {
    state.getRosterStatsImpl = () => ({ owners: [] })
    state.rosterIsFreshImpl = () => false
    let res = trainingModelsRespectVisibility()
    assert.equal(res.passed, false)
    assert.equal(res.results[3]?.passed, false)
    assert.match(res.results[3]?.message ?? '', /No owners in roster/)
    assert.equal(res.results[4]?.passed, true)
    assert.match(res.results[4]?.message ?? '', /Roster stale/)

    state.getRosterStatsImpl = () => ({
      owners: [
        {
          owner: 'other-org',
          privateCount: 1,
          fetchedAt: Date.now(),
          ageMs: 0,
          fresh: true,
        },
      ],
    })
    res = trainingModelsRespectVisibility()
    assert.equal(res.results[3]?.passed, false)
    assert.match(res.results[3]?.message ?? '', /example-org not in roster/)

    state.getRosterStatsImpl = () => ({
      owners: [
        {
          owner: 'example-org',
          privateCount: 0,
          fetchedAt: Date.now(),
          ageMs: 0,
          fresh: true,
        },
      ],
    })
    res = trainingModelsRespectVisibility()
    assert.equal(res.results[3]?.passed, false)
    assert.match(res.results[3]?.message ?? '', /shows 0 private repos/)
  })

  it('flags misclassified public and private repos in visibility check', () => {
    state.isRepoPublicImpl = () => false
    let res = trainingModelsRespectVisibility()
    assert.equal(res.results[4]?.passed, false)
    assert.match(
      res.results[4]?.message ?? '',
      /vowen-registry should be public/,
    )

    state.isRepoPublicImpl = () => true
    res = trainingModelsRespectVisibility()
    assert.equal(res.results[4]?.passed, false)
    assert.match(res.results[4]?.message ?? '', /depscan should be private/)
  })

  it('flags missing proxy imports and missing function calls, and honors --quiet in main', async t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    writeFile(
      path.join(dir, '.vowen/scripts/ai/balancer/proxy.mts'),
      'export const empty = true\n',
    )

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    // Non-quiet failure logs each check with ✗ and sets exitCode = 1
    process.argv = ['node', 'training-models-respect-visibility.mts']
    await state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 0)
    assert.ok(state.infos.some(line => line.includes('✗')))
    assert.ok(state.infos.some(line => line.includes('Missing imports:')))
    assert.ok(
      state.infos.some(line =>
        line.includes('extractFilePathsFromRequest() not called'),
      ),
    )
    assert.ok(
      state.infos.some(line =>
        line.includes('recordFileAccesses() not called'),
      ),
    )
    assert.ok(
      state.infos.some(line =>
        line.includes('filterLadderForTrainingPolicy() not called'),
      ),
    )

    // Quiet failure logs only summary to logger.error
    state.infos = []
    state.errors = []
    process.exitCode = undefined
    process.argv = ['node', 'training-models-respect-visibility.mts', '--quiet']
    await state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(state.infos.length, 0)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0] ?? '', /4 check\(s\) failed/)

    // Quiet success logs nothing
    writeFile(
      path.join(dir, '.vowen/scripts/ai/balancer/proxy.mts'),
      VALID_PROXY_SOURCE,
    )
    state.infos = []
    state.errors = []
    process.exitCode = undefined
    await state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.infos.length, 0)
    assert.equal(state.errors.length, 0)
  })
})

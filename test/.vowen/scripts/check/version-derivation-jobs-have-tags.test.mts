import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface DerivationTagsMockState {
  debugCalls: Array<{ ns: string; msg: string }>
  failMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for(
  'vowen.version-derivation-jobs-have-tags.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/version-derivation-jobs-have-tags.mts'),
).href

const mockState: DerivationTagsMockState = {
  debugCalls: [],
  failMessages: [],
  repoRoot: os.tmpdir(),
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vdt-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-derivation-jobs-have-tags.test.mocks')]
          export function getScriptLogger() {
            return {
              error: () => {},
              fail: msg => state.failMessages.push(msg),
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:vdt-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-derivation-jobs-have-tags.test.mocks')]
          export function debugNs(ns, msg) {
            state.debugCalls.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:vdt-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-derivation-jobs-have-tags.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            state.repoRoot = dir
            REPO_ROOT = dir
          }
        `,
      }
    }
    if (url === 'mock:vdt-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:vdt-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.version-derivation-jobs-have-tags.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:vdt-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:vdt-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:vdt-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:vdt-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:vdt-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DERIVATION_ENTRIES,
  checkoutSignals,
  findDerivationEntry,
  formatViolation,
  hasReachableTags,
  listWorkflowDirs,
  scanWorkflowText,
  scanWorkflows,
  splitJobs,
} =
  await import('../../../../.vowen/scripts/check/version-derivation-jobs-have-tags.mts')

const originalExitCode = process.exitCode
const originalArgv = process.argv

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.failMessages.length = 0
  mockState.setRepoRoot(os.tmpdir())
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('version-derivation-jobs-have-tags', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('splits workflow YAML into top-level jobs and stops on dedent', () => {
    assert.deepEqual(splitJobs('name: empty\njobs:\n'), [])

    const yaml = [
      'name: release',
      'on: push',
      'jobs: # top-level jobs',
      '',
      '  # comment before first job',
      '  build:',
      '    runs-on: ubuntu-latest',
      '\t\t\tsteps:',
      '      - run: echo ok',
      '',
      '  publish:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: node .vowen/scripts/release/bump/run.mts',
      'permissions:',
      '  contents: read',
      '  ignored-after-dedent:',
      '    runs-on: ubuntu-latest',
    ].join('\r\n')

    const jobs = splitJobs(yaml)
    assert.equal(jobs.length, 2)
    assert.equal(jobs[0]?.id, 'build')
    assert.equal(jobs[0]?.startLine, 6)
    assert.equal(jobs[1]?.id, 'publish')
    assert.equal(jobs[1]?.startLine, 11)
  })

  it('detects derivation entries and honors flag requirements', () => {
    const bumpJob = splitJobs(
      [
        'jobs:',
        '  bump:',
        '    steps:',
        '      # comment mentioning --bump',
        '',
        '      - run: node .vowen/scripts/release/bump/run.mts',
      ].join('\n'),
    )[0]!
    const bumpHit = findDerivationEntry(bumpJob)
    assert.equal(bumpHit?.entry.script, DERIVATION_ENTRIES[0]!.script)
    assert.equal(bumpHit?.line, 6)

    const cargoDirectJob = splitJobs(
      [
        'jobs:',
        '  cargo:',
        '    steps:',
        '      # --bump in comment only',
        '      - run: node .vowen/scripts/registry/cargo/publish/run.mts --direct',
      ].join('\n'),
    )[0]!
    assert.equal(findDerivationEntry(cargoDirectJob), undefined)

    const cargoBumpJob = splitJobs(
      [
        'jobs:',
        '  cargo:',
        '    steps:',
        '      - run: |',
        '          ARGS=(--bump)',
        '          node .vowen/scripts/registry/cargo/publish/run.mts "${ARGS[@]}"',
      ].join('\n'),
    )[0]!
    const cargoHit = findDerivationEntry(cargoBumpJob)
    assert.equal(
      cargoHit?.entry.script,
      '.vowen/scripts/registry/cargo/publish/run.mts',
    )
    assert.equal(cargoHit?.line, 6)
  })

  it('collects checkout signals and evaluates reachable tags per job', () => {
    const badJob = splitJobs(
      [
        'jobs:',
        '  bad:',
        '    steps:',
        '      # fetch-depth: 0',
        '      - uses: actions/checkout@v4',
        '        with:',
        '          fetch-depth: 1',
        '          checkout-fetch-depth: 2',
        '          fetch-tags: false',
        '      - run: git fetch --tags --depth=1',
        '      - run: git fetch --tags --no-tags',
      ].join('\n'),
    )[0]!
    assert.deepEqual(checkoutSignals(badJob), [
      'fetch-depth: 1',
      'checkout-fetch-depth: 2',
      'fetch-tags: false',
      '- run: git fetch --tags --depth=1',
      '- run: git fetch --tags --no-tags',
    ])
    assert.equal(hasReachableTags(badJob), false)

    const depthZeroJob = splitJobs(
      [
        'jobs:',
        '  good-depth:',
        '    steps:',
        '      # comment',
        '      - with:',
        "          checkout-fetch-depth: '0' # full history",
      ].join('\n'),
    )[0]!
    assert.equal(hasReachableTags(depthZeroJob), true)

    const gitFetchTagsJob = splitJobs(
      [
        'jobs:',
        '  good-fetch:',
        '    steps:',
        '      - run: git fetch origin --tags',
      ].join('\n'),
    )[0]!
    assert.equal(hasReachableTags(gitFetchTagsJob), true)
  })

  it('scans workflow text and formats violations with and without signals', () => {
    const yaml = [
      'jobs:',
      '  safe:',
      '    steps:',
      '      - with:',
      '          fetch-depth: 0',
      '      - run: node .vowen/scripts/npm/publish/run.mts',
      '  missing-all:',
      '    steps:',
      '      - run: node .vowen/scripts/npm/publish/run-cli.mts',
      '  shallow:',
      '    steps:',
      '      - with:',
      '          fetch-depth: 1',
      '      - run: node .vowen/scripts/release/bump/run.mts',
    ].join('\n')

    const violations = scanWorkflowText('.github\\workflows\\publish.yml', yaml)
    assert.equal(violations.length, 2)
    assert.equal(violations[0]?.relPath, '.github/workflows/publish.yml')
    assert.equal(violations[0]?.jobId, 'missing-all')
    assert.deepEqual(violations[0]?.saw, [])
    assert.equal(violations[1]?.jobId, 'shallow')
    assert.deepEqual(violations[1]?.saw, ['fetch-depth: 1'])

    const noSignalsReport = formatViolation(violations[0]!).join('\n')
    assert.match(noSignalsReport, /no fetch-depth \/ fetch-tags input at all/)
    const withSignalsReport = formatViolation(violations[1]!).join('\n')
    assert.match(withSignalsReport, /Saw:\s+fetch-depth: 1/)
  })

  it('discovers live and template workflow directories and scans .yml/.yaml files', t => {
    const emptyRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-vdt-empty-'))
    t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))
    assert.deepEqual(listWorkflowDirs(emptyRepo), [])
    assert.deepEqual(scanWorkflows(emptyRepo), [])

    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-vdt-tree-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))

    const liveDir = path.join(repo, '.github', 'workflows')
    const baseUniversalDir = path.join(
      repo,
      'template',
      'base',
      'universal',
      '.github',
      'workflows',
    )
    const condNodeDir = path.join(
      repo,
      'template',
      'base',
      'conditional',
      'node',
      '.github',
      'workflows',
    )
    const presetDir = path.join(repo, 'template', 'preset')
    const presetRustDir = path.join(presetDir, 'rust', '.github', 'workflows')

    mkdirSync(liveDir, { recursive: true })
    mkdirSync(baseUniversalDir, { recursive: true })
    mkdirSync(condNodeDir, { recursive: true })
    mkdirSync(presetRustDir, { recursive: true })
    // Non-directory entry inside preset/ should be ignored by subdirNames.
    writeFileSync(path.join(presetDir, 'README.md'), 'ignore\n', 'utf8')
    // Non-workflow file and subdirectory inside workflow dir should be ignored.
    mkdirSync(path.join(liveDir, 'nested'), { recursive: true })
    writeFileSync(path.join(liveDir, 'notes.txt'), 'ignore\n', 'utf8')
    writeFileSync(
      path.join(liveDir, 'ci.yml'),
      'jobs:\n  test:\n    steps:\n      - run: echo ok\n',
      'utf8',
    )
    writeFileSync(
      path.join(condNodeDir, 'publish.yaml'),
      'jobs:\n  pub:\n    steps:\n      - run: node .vowen/scripts/npm/publish/run.mts\n',
      'utf8',
    )

    const dirs = listWorkflowDirs(repo)
    assert.deepEqual(dirs, [
      '.github/workflows',
      'template/base/universal/.github/workflows',
      'template/base/conditional/node/.github/workflows',
      'template/preset/rust/.github/workflows',
    ])

    const violations = scanWorkflows(repo)
    assert.equal(violations.length, 1)
    assert.equal(
      violations[0]?.relPath,
      'template/base/conditional/node/.github/workflows/publish.yaml',
    )

    // Template without conditional/preset subdirs covers absent root in subdirNames.
    const minimalTemplateRepo = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-vdt-min-tpl-'),
    )
    t.after(() => rmSync(minimalTemplateRepo, { recursive: true, force: true }))
    mkdirSync(
      path.join(
        minimalTemplateRepo,
        'template',
        'base',
        'universal',
        '.github',
        'workflows',
      ),
      { recursive: true },
    )
    assert.deepEqual(listWorkflowDirs(minimalTemplateRepo), [
      'template/base/universal/.github/workflows',
    ])
  })

  it('runs main for failing, clean, and --quiet modes', t => {
    const failRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-vdt-main-fail-'))
    t.after(() => rmSync(failRepo, { recursive: true, force: true }))
    const wfDir = path.join(failRepo, '.github', 'workflows')
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      path.join(wfDir, 'release.yml'),
      'jobs:\n  release:\n    steps:\n      - run: node .vowen/scripts/release/bump/run.mts\n',
      'utf8',
    )

    mockState.setRepoRoot(failRepo)
    process.argv = ['node', 'version-derivation-jobs-have-tags.mts']
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(
      mockState.failMessages[0]!,
      /version-derivation jobs check out without the v\* tags/,
    )

    const cleanRepo = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-vdt-main-clean-'),
    )
    t.after(() => rmSync(cleanRepo, { recursive: true, force: true }))
    process.exitCode = 0
    mockState.failMessages.length = 0
    mockState.setRepoRoot(cleanRepo)
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    mockState.debugCalls.length = 0
    process.argv = ['node', 'version-derivation-jobs-have-tags.mts', '--quiet']
    mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.debugCalls.length, 0)
  })
})

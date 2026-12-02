import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-modes-'))

const MOCK_KEY = Symbol.for('vowen.test.workflowCacheModesMocks')
const mockState = {
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>,
  logs: {
    info: [] as string[],
    error: [] as string[],
  },
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cache-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.workflowCacheModesMocks')].repoRoot`,
      }
    }
    if (url === 'mock:cache-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:cache-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowCacheModesMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:cache-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowCacheModesMocks')]
          export function getScriptLogger() {
            return {
              info(message) { state.logs.info.push(message) },
              log(message) { state.logs.info.push(message) },
              warn(message) { state.logs.error.push(message) },
              error(message) { state.logs.error.push(message) },
              fail(message) { state.logs.error.push(message) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/workflow-cache-modes-are-safe.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:cache-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cache-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cache-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cache-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { analyzeWorkflowCacheModes, main, resolveWorkflowCacheSource } =
  await import('../../../../.vowen/scripts/check/workflow-cache-modes-are-safe.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('workflow-cache-modes-are-safe', () => {
  it('reports invalid YAML, missing jobs mapping, and invalid workflow cache-mode', () => {
    assert.deepEqual(analyzeWorkflowCacheModes('jobs: [unclosed'), {
      findings: ['invalid workflow YAML'],
      externalCalls: [],
    })
    assert.deepEqual(analyzeWorkflowCacheModes('- just-a-list'), {
      findings: ['workflow must contain a jobs mapping'],
      externalCalls: [],
    })
    assert.deepEqual(analyzeWorkflowCacheModes('on: push\njobs: invalid'), {
      findings: ['workflow must contain a jobs mapping'],
      externalCalls: [],
    })

    const badMode = analyzeWorkflowCacheModes(
      `on:
  push:
cache-mode: bogus
jobs:
  skipped: not-an-object
  build:
    cache-mode: invalid
`,
    )
    assert.deepEqual(badMode.findings, [
      'workflow cache-mode must be read, write, write-only, or none',
      'build: cache-mode must be a supported literal',
    ])
  })

  it('enforces low-trust trigger restrictions across string, array, object, and missing triggers', () => {
    const untrustedString = analyzeWorkflowCacheModes(
      `on: pull_request
cache-mode: write
jobs:
  build:
    steps: []
`,
    )
    assert.deepEqual(untrustedString.findings, [
      'build: low-trust triggers must not grant cache saves',
    ])

    const untrustedArray = analyzeWorkflowCacheModes(
      `on: [push, pull_request_target]
jobs:
  build:
    cache-mode: write-only
`,
    )
    assert.deepEqual(untrustedArray.findings, [
      'build: low-trust triggers must not grant cache saves',
    ])

    const noTriggers = analyzeWorkflowCacheModes(
      `on: 123
jobs:
  build:
    cache-mode: write
`,
    )
    assert.deepEqual(noTriggers.findings, [
      'build: low-trust triggers must not grant cache saves',
    ])

    const trustedObject = analyzeWorkflowCacheModes(
      `on:
  push:
    branches: [main]
cache-mode: write
jobs:
  build:
    steps: []
`,
    )
    assert.deepEqual(trustedObject, { findings: [], externalCalls: [] })
  })

  it('checks reusable workflow caps, unresolved references, cycles, and external calls', () => {
    const sources = new Map<string, string>([
      [
        '.github/workflows/caller.yml',
        `on: push
cache-mode: read
jobs:
  call-write:
    uses: ./.github/workflows/callee.yml
  call-missing:
    uses: ./.github/workflows/missing.yml
  call-external:
    uses: org/repo/.github/workflows/ext.yml@v1
`,
      ],
      [
        '.github/workflows/callee.yml',
        `on: workflow_call
cache-mode: write
jobs:
  inner:
    cache-mode: write
    uses: ./.github/workflows/cycle-a.yml
`,
      ],
      [
        '.github/workflows/cycle-a.yml',
        `on: workflow_call
jobs:
  loop:
    uses: ./.github/workflows/callee.yml
`,
      ],
    ])

    const result = analyzeWorkflowCacheModes(
      sources.get('.github/workflows/caller.yml')!,
      {
        workflowFile: '.github/workflows/caller.yml',
        resolveLocal: reference =>
          resolveWorkflowCacheSource(reference, {
            workflowFile: '.github/workflows/caller.yml',
            sources,
          }),
      },
    )

    assert.deepEqual(result.externalCalls, [
      'org/repo/.github/workflows/ext.yml@v1',
    ])
    assert.deepEqual(result.findings, [
      'call-write: inner: cache-mode exceeds the reusable caller cap',
      'call-write: inner: loop: reusable workflow cycle at ./.github/workflows/callee.yml',
      'call-missing: local reusable workflow is unresolved: ./.github/workflows/missing.yml',
    ])

    assert.equal(
      resolveWorkflowCacheSource('./.github/workflows/reusable.yml', {
        workflowFile: 'template\\base\\.github\\workflows\\caller.yml',
        sources: new Map([
          [
            'template/base/.github/workflows/reusable.yml',
            'on: workflow_call\njobs: {}\n',
          ],
        ]),
      }),
      'on: workflow_call\njobs: {}\n',
    )
  })

  it('enforces protected cache roles, inferred cache-disabled none, and ODAI setup rules', () => {
    const missingProtectedJob = analyzeWorkflowCacheModes(
      `on: workflow_dispatch
jobs:
  other:
    cache-mode: none
`,
      { workflowFile: '.github/workflows/scan-codeql.yml' },
    )
    assert.deepEqual(missingProtectedJob.findings, [
      'plan: protected cache role job is missing',
    ])

    const optionalMissingOk = analyzeWorkflowCacheModes(
      `on: push
jobs:
  build:
    cache-mode: read
`,
      { workflowFile: '.github/workflows/ci-gates.yml' },
    )
    assert.deepEqual(optionalMissingOk.findings, [])

    const ciFixFindings = analyzeWorkflowCacheModes(
      `on: workflow_dispatch
jobs:
  repair:
    steps:
      - uses: ./.github/actions/vowen/setup-and-install
        with:
          cache: 'false'
      - uses: ./.github/actions/vowen/checkout
      - run: echo ok
  helper:
    steps:
      - uses: ./.github/actions/vowen/setup-and-install
        with:
          cache: 'false'
      - run: node scripts/vowen/cache/save.mts
  helper2:
    steps:
      - uses: ./.github/actions/vowen/setup-and-install
        with:
          cache: 'false'
      - uses: ./.github/actions/vowen/unknown-action
  helper3:
    steps:
      - uses: ./.github/actions/vowen/setup-and-install
        with:
          cache: 'false'
      - not-an-object
`,
      { workflowFile: '.github/workflows/ci-fix.yml' },
    )
    assert.deepEqual(ciFixFindings.findings, [
      'helper: protected ai-repair role requires cache-mode: none',
      'helper2: protected ai-repair role requires cache-mode: none',
      'helper3: protected ai-repair role requires cache-mode: none',
    ])

    const odaiViolations = analyzeWorkflowCacheModes(
      `on: push
jobs:
  release:
    continue-on-error: true
    steps:
      - uses: ./.github/actions/vowen/setup-and-install
      - uses: ./.github/actions/vowen/setup-odai
        if: \${{ always() }}
        continue-on-error: true
        with:
          prebaked-image: img
          optional: false
          extra: bad
      - run: node scripts/vowen/npm-publish.mts
  non-release-odai:
    cache-mode: write
    steps:
      - uses: ./.github/actions/vowen/setup-odai
        with:
          optional: true
      - run: node scripts/vowen/weekly-update.mts
`,
      { workflowFile: '.github/workflows/custom.yml' },
    )
    assert.deepEqual(odaiViolations.findings, [
      'release: npm-publish must follow required ODAI setup',
      'release: publish path requires setup-and-install cache: false',
      'release: protected odai-consumer role requires cache-mode: read',
      'release: ODAI consumers require explicit read-only cache access',
      'release: required ODAI job must not be allowed to fail',
      'release: ODAI setup accepts only the immutable prebaked-image input',
      'release: optional ODAI setup is only allowed for release advice',
      'release: required ODAI setup must not be skipped or allowed to fail',
      'non-release-odai: ODAI consumers require explicit read-only cache access',
      'non-release-odai: optional ODAI setup is only allowed for release advice',
    ])

    const validReleaseAdvice = analyzeWorkflowCacheModes(
      `on: workflow_dispatch
jobs:
  release:
    cache-mode: read
    continue-on-error: false
    steps:
      - uses: ./.github/actions/vowen/setup-and-install
        with:
          cache: 'false'
      - uses: ./.github/actions/vowen/setup-odai
        if: \${{ inputs.resume-publish != true }}
        continue-on-error: false
        with:
          optional: true
      - run: node scripts/vowen/npm-publish.mts
`,
      { workflowFile: '.github/workflows/release.yml' },
    )
    assert.deepEqual(validReleaseAdvice.findings, [])

    const missingOdaiSetup = analyzeWorkflowCacheModes(
      `on: schedule
jobs:
  verify:
    cache-mode: read
    steps:
      - run: echo noop
`,
      { workflowFile: '.github/workflows/cron-weekly-odai-cache.yml' },
    )
    assert.deepEqual(missingOdaiSetup.findings, [
      'verify: protected ODAI role requires its setup step',
    ])
  })

  it('wires runMain on import and runs main() over an isolated temp repository', async t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(
      mockState.runMainCalls[0]!.meta.help,
      'Usage: node .vowen/scripts/check/workflow-cache-modes-are-safe.mts',
    )

    t.after(() => {
      mockState.logs.info.length = 0
      mockState.logs.error.length = 0
      rmSync(path.join(tmpRoot, '.github'), { recursive: true, force: true })
    })

    mkdirSync(path.join(tmpRoot, '.github/workflows'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, '.github/workflows/callee.yml'),
      `on: workflow_call
cache-mode: read
jobs:
  work:
    steps: []
`,
      'utf8',
    )
    writeFileSync(
      path.join(tmpRoot, '.github/workflows/ci.yml'),
      `on: push
cache-mode: read
jobs:
  call-local:
    uses: ./.github/workflows/callee.yml
  call-ext:
    uses: owner/repo/.github/workflows/other.yml@v1
`,
      'utf8',
    )

    mockState.logs.info.length = 0
    mockState.logs.error.length = 0
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.logs.error.length, 0)
    assert.deepEqual(mockState.logs.info, [
      '.github/workflows/ci.yml: external callee owner/repo/.github/workflows/other.yml@v1 requires separate cache-mode review.',
    ])

    writeFileSync(
      path.join(tmpRoot, '.github/workflows/bad.yml'),
      `on: pull_request
cache-mode: write
jobs:
  build:
    steps: []
`,
      'utf8',
    )
    mockState.logs.info.length = 0
    mockState.logs.error.length = 0
    assert.equal(await main(), 1)
    assert.deepEqual(mockState.logs.error, [
      '.github/workflows/bad.yml: build: low-trust triggers must not grant cache saves. Fix the workflow cache-mode policy.',
    ])
  })
})

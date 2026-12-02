import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  failMessages: string[]
  gitResult: { status: number | null; stdout?: string | undefined }
  languages: string[]
  lockCoverage: {
    coveredWorkflows: Set<string>
    findings: string[]
    lockPresent: boolean
  }
  logMessages: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.third-party-actions-are-absent.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/third-party-actions-are-absent.mts'),
).href

const originalExitCode = process.exitCode
const mockState: MockState = {
  failMessages: [],
  gitResult: { status: 0, stdout: '' },
  languages: ['javascript'],
  lockCoverage: {
    coveredWorkflows: new Set(),
    findings: [],
    lockPresent: true,
  },
  logMessages: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:tpaa-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.third-party-actions-are-absent.test.mocks')]
          export function gitSync() {
            return state.gitResult
          }
        `,
      }
    }
    if (url === 'mock:tpaa-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.third-party-actions-are-absent.test.mocks')]
          export function checkWorkflowActionsLockCoverage() {
            return state.lockCoverage
          }
        `,
      }
    }
    if (url === 'mock:tpaa-posture') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.third-party-actions-are-absent.test.mocks')]
          export function scanPresentLanguages() {
            return state.languages
          }
        `,
      }
    }
    if (url === 'mock:tpaa-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.third-party-actions-are-absent.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:tpaa-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:tpaa-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.third-party-actions-are-absent.test.mocks')]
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
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:tpaa-git' }
      }
      if (specifier === './workflow-actions-are-locked.mts') {
        return { shortCircuit: true, url: 'mock:tpaa-lock' }
      }
      if (specifier === '../security/posture-probe.mts') {
        return { shortCircuit: true, url: 'mock:tpaa-posture' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:tpaa-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:tpaa-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:tpaa-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  extractUsesRefs,
  isAllowedRef,
  main,
  scanWorkflow,
  trackedWorkflowFiles,
} =
  await import('../../../../.vowen/scripts/check/third-party-actions-are-absent.mts')
const { CODEQL_ACTION_SHA, CODEQL_WORKFLOW_PATH } =
  await import('../../../../.vowen/scripts/security/codeql-workflow.mts')

afterEach(() => {
  mockState.failMessages.length = 0
  mockState.gitResult = { status: 0, stdout: '' }
  mockState.languages = ['javascript']
  mockState.lockCoverage = {
    coveredWorkflows: new Set(),
    findings: [],
    lockPresent: true,
  }
  mockState.logMessages.length = 0
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('third-party-actions-are-absent', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    mockState.gitResult = { status: 1, stdout: '' }
    mockState.runMainCalls[0]!.fn()
    assert.notEqual(process.exitCode, 1)
  })

  it('lists tracked .yml and .yaml workflow files and handles non-zero git exit', () => {
    mockState.gitResult = { status: 1, stdout: '.github/workflows/a.yml\0' }
    assert.deepEqual(trackedWorkflowFiles('.'), [])

    mockState.gitResult = { status: 0, stdout: undefined }
    assert.deepEqual(trackedWorkflowFiles('.'), [])

    mockState.gitResult = {
      status: 0,
      stdout: [
        '.github/workflows/ci.yml',
        '.github/workflows/release.yaml',
        '.github/workflows/README.md',
        '',
      ].join('\0'),
    }
    assert.deepEqual(trackedWorkflowFiles('.'), [
      '.github/workflows/ci.yml',
      '.github/workflows/release.yaml',
    ])
  })

  it('extracts uses refs and validates allowed local, self, docker, pinned, and locked refs', () => {
    const refs = extractUsesRefs(
      [
        'steps:',
        '  - uses: ./.github/actions/vowen/checkout',
        '  - uses: $/./.github/actions/local # inline comment',
        '  - uses: "docker://alpine:3.20"',
      ].join('\n'),
    )
    assert.deepEqual(refs, [
      './.github/actions/vowen/checkout',
      '$/./.github/actions/local',
      'docker://alpine:3.20',
    ])

    assert.equal(isAllowedRef('./.github/actions/vowen/setup'), true)
    assert.equal(isAllowedRef('$/./.github/actions/local'), true)
    assert.equal(isAllowedRef('docker://node:22-alpine'), true)
    assert.equal(
      isAllowedRef(
        'depot/setup-action@91bc8495a33ebfc504ffc89e5674379ccf23c29c',
      ),
      true,
    )
    assert.equal(
      isAllowedRef(`github/codeql-action/init@${CODEQL_ACTION_SHA}`),
      true,
    )
    assert.equal(
      isAllowedRef(
        'actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683',
        { lockCovered: true },
      ),
      true,
    )
    assert.equal(
      isAllowedRef(
        'org/repo/.github/workflows/reusable.yml@11bd71901bbe5b1630ceea73d27597364c9af683',
        { lockCovered: true },
      ),
      true,
    )
    assert.equal(
      isAllowedRef('Depot/Setup-Action@v1', { lockCovered: true }),
      false,
    )
    assert.equal(
      isAllowedRef('GitHub/CodeQL-Action/init@v3', { lockCovered: true }),
      false,
    )
    assert.equal(isAllowedRef('actions/checkout@v4'), false)
  })

  it('scans workflows for unapproved refs and validates the CodeQL contract', () => {
    assert.deepEqual(
      scanWorkflow(
        'steps:\n  - uses: ./.github/actions/vowen/setup\n',
        '.github/workflows/ci.yml',
      ),
      [],
    )

    const unapproved = scanWorkflow(
      'steps:\n  - uses: actions/checkout@v4\n',
      '.github/workflows/ci.yml',
    )
    assert.equal(unapproved.length, 1)
    assert.match(unapproved[0]!, /unapproved third-party action/)

    const missingLanguages = scanWorkflow(
      'name: CodeQL\n',
      CODEQL_WORKFLOW_PATH,
    )
    assert.deepEqual(missingLanguages, [
      `${CODEQL_WORKFLOW_PATH}: CodeQL language inventory is unavailable; inspect the tracked source before validating the workflow`,
    ])

    const withLanguages = scanWorkflow('name: CodeQL\n', CODEQL_WORKFLOW_PATH, {
      languages: ['javascript'],
    })
    assert.ok(withLanguages.length > 0)
    assert.ok(
      withLanguages.every(item => item.startsWith(`${CODEQL_WORKFLOW_PATH}: `)),
    )
  })

  it('runs main against clean workflows while skipping unreadable workflow files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tpaa-clean-'))
    const origCwd = process.cwd()
    t.after(() => {
      process.chdir(origCwd)
      rmSync(dir, { recursive: true, force: true })
    })

    mkdirSync(path.join(dir, '.github/workflows'), { recursive: true })
    writeFileSync(
      path.join(dir, '.github/workflows/ci.yml'),
      'steps:\n  - uses: ./.github/actions/vowen/setup\n',
      'utf8',
    )
    process.chdir(dir)

    mockState.gitResult = {
      status: 0,
      stdout: '.github/workflows/ci.yml\0.github/workflows/missing.yml\0',
    }
    mockState.lockCoverage = {
      coveredWorkflows: new Set(['.github/workflows/ci.yml']),
      findings: [],
      lockPresent: true,
    }

    main()
    assert.notEqual(process.exitCode, 1)
    assert.deepEqual(mockState.logMessages, [
      'workflow actions use local composites, container images or approved exact pins.',
    ])
  })

  it('runs main and fails when lock coverage, uses refs, or CodeQL contract fail', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tpaa-fail-'))
    const origCwd = process.cwd()
    t.after(() => {
      process.chdir(origCwd)
      rmSync(dir, { recursive: true, force: true })
    })

    mkdirSync(path.join(dir, '.github/workflows'), { recursive: true })
    writeFileSync(
      path.join(dir, '.github/workflows/ci.yml'),
      'steps:\n  - uses: actions/checkout@v4\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, CODEQL_WORKFLOW_PATH),
      'name: CodeQL\n',
      'utf8',
    )
    process.chdir(dir)

    mockState.gitResult = {
      status: 0,
      stdout: `.github/workflows/ci.yml\0${CODEQL_WORKFLOW_PATH}\0`,
    }
    mockState.lockCoverage = {
      coveredWorkflows: new Set(),
      findings: ['.github/workflows/ci.yml: lock mismatch'],
      lockPresent: true,
    }

    main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.failMessages.some(m =>
        m.includes('.github/workflows/ci.yml: lock mismatch'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(m =>
        m.includes('unapproved third-party action'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(m => m.includes(CODEQL_WORKFLOW_PATH)),
    )
    assert.ok(
      mockState.failMessages.some(m =>
        m.includes('workflow action violation(s) found'),
      ),
    )
  })
})

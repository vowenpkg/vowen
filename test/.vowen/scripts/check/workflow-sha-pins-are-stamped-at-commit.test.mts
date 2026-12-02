import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  debugCalls: Array<{ message: string; namespace: string }>
  errorMessages: string[]
  failMessages: string[]
  gitResult: { status: number | null; stdout?: string | undefined }
  groupDepth: number
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.workflow-sha-pins-are-stamped-at-commit.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workflow-sha-pins-are-stamped-at-commit.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-workflow-sha-pins-init-'),
)
const mockState: MockState = {
  debugCalls: [],
  errorMessages: [],
  failMessages: [],
  gitResult: { status: 0, stdout: '' },
  groupDepth: 0,
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wsp-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-sha-pins-are-stamped-at-commit.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:wsp-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-sha-pins-are-stamped-at-commit.test.mocks')]
          export function gitSync() {
            return state.gitResult
          }
        `,
      }
    }
    if (url === 'mock:wsp-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-sha-pins-are-stamped-at-commit.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              group: () => { state.groupDepth += 1 },
              groupEnd: () => { state.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:wsp-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-sha-pins-are-stamped-at-commit.test.mocks')]
          export function debugNs(namespace, message) {
            state.debugCalls.push({ message, namespace })
          }
        `,
      }
    }
    if (url === 'mock:wsp-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wsp-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflow-sha-pins-are-stamped-at-commit.test.mocks')]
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
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wsp-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:wsp-git' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wsp-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:wsp-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wsp-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wsp-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  PIN_STAMP_ALLOW_MARKER,
  PIN_STAMP_COMMENT_RE,
  USES_SHA_PIN_RE,
  findUnstampedPins,
  findUnstampedPinsInTree,
  isPinStampedSurface,
  trackedPinStampedSurfaces,
} =
  await import('../../../../.vowen/scripts/check/workflow-sha-pins-are-stamped-at-commit.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode
const SAMPLE_SHA = '11bd71901bbe5b1630ceea73d27597364c9af683'

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errorMessages.length = 0
  mockState.failMessages.length = 0
  mockState.gitResult = { status: 0, stdout: '' }
  mockState.groupDepth = 0
  for (const entry of readdirSync(initialRepo)) {
    rmSync(path.join(initialRepo, entry), { recursive: true, force: true })
  }
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('workflow-sha-pins-are-stamped-at-commit', () => {
  it('exports expected regex patterns and allow marker', () => {
    assert.ok(USES_SHA_PIN_RE instanceof RegExp)
    assert.ok(PIN_STAMP_COMMENT_RE.test('# v4.2.2 (2025-01-15)'))
    assert.equal(PIN_STAMP_COMMENT_RE.test('# v4.2.2'), false)
    assert.equal(
      PIN_STAMP_ALLOW_MARKER,
      '# oxlint-disable-next-line vowen/workflow-uses-has-stamp',
    )
  })

  it('isPinStampedSurface identifies workflows and composite actions while excluding non-yaml and never-gated files', () => {
    assert.equal(isPinStampedSurface('.github/workflows/ci.yml'), true)
    assert.equal(isPinStampedSurface('.github/workflows/release.yaml'), true)
    assert.equal(
      isPinStampedSurface('template/preset/universal/.github/workflows/ci.yml'),
      true,
    )
    assert.equal(isPinStampedSurface('.github/workflows/sub/nested.yml'), false)
    assert.equal(isPinStampedSurface('.github/workflows/ci.lock.yml'), false)
    assert.equal(isPinStampedSurface('tmp/.github/workflows/ci.yml'), false)
    assert.equal(isPinStampedSurface('.github/workflows/README.md'), false)
    assert.equal(isPinStampedSurface('.github/actions/action.yml'), true)
    assert.equal(
      isPinStampedSurface('.github/actions/vowen/setup/action.yaml'),
      true,
    )
    assert.equal(
      isPinStampedSurface(
        'template\\base\\universal\\.github\\actions\\repo\\foo\\action.yml',
      ),
      true,
    )
    assert.equal(isPinStampedSurface('.github/actions/foo/helper.yml'), false)
  })

  it('findUnstampedPins reports missing and malformed comments while honoring valid stamps and overrides', () => {
    const content = [
      '',
      'steps:',
      '  - uses: ./.github/actions/vowen/setup',
      '  - uses: actions/checkout@v4',
      `  - uses: actions/checkout@${SAMPLE_SHA} # v4.2.2 (2025-01-15)`,
      `  - uses: actions/setup-node@${SAMPLE_SHA} ${PIN_STAMP_ALLOW_MARKER}`,
      `  - uses: actions/cache@${SAMPLE_SHA}`,
      `  uses: actions/upload-artifact@${SAMPLE_SHA} # v4.6.0`,
    ].join('\r\n')

    assert.deepEqual(findUnstampedPins('.github/workflows/ci.yml', content), [
      {
        file: '.github/workflows/ci.yml',
        line: 7,
        reason: 'no comment on the pin',
        text: `- uses: actions/cache@${SAMPLE_SHA}`,
      },
      {
        file: '.github/workflows/ci.yml',
        line: 8,
        reason: 'comment is not `# <label> (YYYY-MM-DD)` (got: # v4.6.0)',
        text: `uses: actions/upload-artifact@${SAMPLE_SHA} # v4.6.0`,
      },
    ])
  })

  it('trackedPinStampedSurfaces filters git ls-files output and handles failures', () => {
    mockState.gitResult = { status: 1, stdout: '.github/workflows/ci.yml\n' }
    assert.deepEqual(trackedPinStampedSurfaces(initialRepo), [])

    mockState.gitResult = { status: 0, stdout: undefined }
    assert.deepEqual(trackedPinStampedSurfaces(initialRepo), [])

    mockState.gitResult = {
      status: 0,
      stdout: [
        '.github/workflows/ci.yml',
        '.github/workflows/agent.lock.yml',
        '.github\\actions\\vowen\\setup\\action.yaml',
        'src/config.yml',
        '',
      ].join('\r\n'),
    }
    assert.deepEqual(trackedPinStampedSurfaces(initialRepo), [
      '.github/workflows/ci.yml',
      '.github/actions/vowen/setup/action.yaml',
    ])
  })

  it('findUnstampedPinsInTree scans readable tracked files and skips missing files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wsp-tree-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
    writeFileSync(
      path.join(dir, '.github', 'workflows', 'ci.yml'),
      `steps:\n  - uses: actions/checkout@${SAMPLE_SHA}\n`,
      'utf8',
    )
    mockState.gitResult = {
      status: 0,
      stdout: '.github/workflows/ci.yml\n.github/workflows/ghost.yml\n',
    }

    const findings = findUnstampedPinsInTree(dir)
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.file, '.github/workflows/ci.yml')
    assert.equal(findings[0]?.line, 2)
  })

  it('main passes cleanly when all pins are stamped and respects --quiet', () => {
    mkdirSync(path.join(initialRepo, '.github', 'workflows'), {
      recursive: true,
    })
    writeFileSync(
      path.join(initialRepo, '.github', 'workflows', 'ci.yml'),
      `steps:\n  - uses: actions/checkout@${SAMPLE_SHA} # v4.2.2 (2025-01-15)\n`,
      'utf8',
    )
    mockState.gitResult = {
      status: 0,
      stdout: '.github/workflows/ci.yml\n',
    }

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.help ?? '', /--quiet/)

    process.argv = ['node', 'script.mts']
    mockState.runMainCalls[0]!.fn()
    assert.notEqual(process.exitCode, 1)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespace, 'vowen:check')

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    mockState.runMainCalls[0]!.fn()
    assert.notEqual(process.exitCode, 1)
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('main fails with exitCode 1 and logs diagnostic guidance on unstamped pins', () => {
    mkdirSync(path.join(initialRepo, '.github', 'actions', 'vowen', 'setup'), {
      recursive: true,
    })
    writeFileSync(
      path.join(
        initialRepo,
        '.github',
        'actions',
        'vowen',
        'setup',
        'action.yml',
      ),
      `runs:\n  steps:\n    - uses: actions/checkout@${SAMPLE_SHA}\n`,
      'utf8',
    )
    mockState.gitResult = {
      status: 0,
      stdout: '.github/actions/vowen/setup/action.yml\n',
    }

    process.argv = ['node', 'script.mts']
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /1 SHA pin\(s\) missing/)
    assert.ok(
      mockState.errorMessages.some(m =>
        m.includes(
          '.github/actions/vowen/setup/action.yml:3 — no comment on the pin',
        ),
      ),
    )
    assert.ok(
      mockState.errorMessages.some(m => m.includes(PIN_STAMP_ALLOW_MARKER)),
    )
  })
})

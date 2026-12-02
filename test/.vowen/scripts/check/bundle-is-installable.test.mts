import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface BundleFinding {
  detail: string
  fix: string
  kind: string
  path: string
}

interface EntryCall {
  fn: () => Promise<void> | void
  meta: unknown
}

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  entryCalls: EntryCall[]
  failLogs: string[]
  findings: BundleFinding[]
}

const MOCK_KEY = Symbol.for('vowen.test.bundleIsInstallable.mocks')
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(SCRIPTS_DIR, 'check/bundle-is-installable.mts')

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'bundle-installable-test-'))

const mockState: MockState = {
  debugCalls: [],
  entryCalls: [],
  failLogs: [],
  findings: [],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${scriptUrl('paths.mts')}?bundle-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(tempRoot)}
        `,
      }
    }
    if (url === `${scriptUrl('process/script-output.mts')}?bundle-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bundleIsInstallable.mocks')]
          const logger = {
            fail(message) { state.failLogs.push(message) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${scriptUrl('check/debug.mts')}?bundle-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bundleIsInstallable.mocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === `${scriptUrl('process/is-main-module.mts')}?bundle-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${scriptUrl('process/main/run.mts')}?bundle-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bundleIsInstallable.mocks')]
          export function runMain(fn, meta) {
            state.entryCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === pathToFileURL(TARGET_PATH).href) {
      if (specifier === '../paths.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('paths.mts')}?bundle-mock=1`,
        }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/script-output.mts')}?bundle-mock=1`,
        }
      }
      if (specifier === './debug.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('check/debug.mts')}?bundle-mock=1`,
        }
      }
      if (specifier === '../process/is-main-module.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/is-main-module.mts')}?bundle-mock=1`,
        }
      }
      if (specifier === '../process/main/run.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/main/run.mts')}?bundle-mock=1`,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = await import(pathToFileURL(TARGET_PATH).href)

test.after(() => {
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
})

test('formatBundleFindings formats findings with kind, path, detail, and fix', () => {
  const formatted = mod.formatBundleFindings([
    {
      detail: 'hash mismatch',
      fix: 'rebuild bundle',
      kind: 'sha256',
      path: '.claude/hooks/vowen/index.cjs',
    },
    {
      detail: 'missing marker',
      fix: 're-sync',
      kind: 'marker',
      path: 'AGENTS.md',
    },
  ])
  assert.equal(
    formatted,
    [
      '  [sha256] .claude/hooks/vowen/index.cjs',
      '    hash mismatch',
      '    Fix: rebuild bundle',
      '  [marker] AGENTS.md',
      '    missing marker',
      '    Fix: re-sync',
    ].join('\n'),
  )
})

test('entrypoint registers runMain callback when isMainModule returns true', async () => {
  assert.equal(mockState.entryCalls.length, 1)
  const entry = mockState.entryCalls[0]!
  assert.equal((entry.meta as { json?: string }).json, 'result')
  await entry.fn()
  assert.equal(mockState.failLogs.length, 0)
})

test('main passes vacuously when validator script is absent, then delegates when present', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    mockState.debugCalls = []
    mockState.failLogs = []
    mockState.findings = []
  })

  // 1. Validator absent -> vacuous return
  await mod.main()
  assert.equal(mockState.debugCalls.length, 0)
  assert.equal(mockState.failLogs.length, 0)
  assert.equal(process.exitCode, prevExitCode)

  // 2. Create fake validator in isolated temp dir
  const validatorPath = path.join(
    tempRoot,
    'scripts/repo/validate-publish-bundle.mts',
  )
  mkdirSync(path.dirname(validatorPath), { recursive: true })
  writeFileSync(
    validatorPath,
    `
    export async function validateBundle() {
      return globalThis[Symbol.for('vowen.test.bundleIsInstallable.mocks')].findings
    }
    `,
  )

  // 2a. Zero findings -> debugNs log and return without failure
  mockState.findings = []
  await mod.main()
  assert.equal(mockState.debugCalls.length, 1)
  assert.deepEqual(mockState.debugCalls[0], {
    args: ['bundle-round-trips: all checks passed'],
    namespaces: 'vowen:check',
  })
  assert.equal(mockState.failLogs.length, 0)

  // 2b. Non-empty findings -> logger.fail and exitCode = 1
  mockState.findings = [
    {
      detail: 'bad tar entry',
      fix: 'run build',
      kind: 'missing',
      path: 'foo/bar.mts',
    },
  ]
  await mod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.failLogs.length, 1)
  assert.match(mockState.failLogs[0]!, /1 problem\(s\) found/)
  assert.match(mockState.failLogs[0]!, /\[missing\] foo\/bar\.mts/)
})

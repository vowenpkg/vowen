import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface RepoUpdateCall {
  name: string
  options: { apply?: boolean | undefined } | undefined
}

interface ExternalToolsMockState {
  externalToolsUpdateCalls: Array<readonly string[]>
  externalToolsUpdateResult: number
  logs: LogEntry[]
  reconcileCalls: number
  reconcileResult: number
  repoUpdateCalls: RepoUpdateCall[]
  scriptArgs: string[]
  setPnpmWorkspaceYaml: (yamlPath: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.updateExternalToolsMocks')
const initialYamlPath = path.join(
  os.tmpdir(),
  'vowen-external-tools-init',
  'pnpm-workspace.yaml',
)

const mockState: ExternalToolsMockState = {
  externalToolsUpdateCalls: [],
  externalToolsUpdateResult: 0,
  logs: [],
  reconcileCalls: 0,
  reconcileResult: 0,
  repoUpdateCalls: [],
  scriptArgs: [],
  setPnpmWorkspaceYaml: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ext-tools-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateExternalToolsMocks')]
          const loggerProxy = {
            error(message) { state.logs.push({ level: 'error', message: String(message) }) },
            fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
            info(message) { state.logs.push({ level: 'info', message: String(message) }) },
            log(message) { state.logs.push({ level: 'log', message: String(message) }) },
            warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
          }
          export function getScriptArgs() { return state.scriptArgs }
          export function getScriptLogger() { return loggerProxy }
        `,
      }
    }
    if (url === 'mock:ext-tools-ai-clients') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateExternalToolsMocks')]
          export async function reconcileManagedAiClients() {
            state.reconcileCalls += 1
            return state.reconcileResult
          }
        `,
      }
    }
    if (url === 'mock:ext-tools-updater') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateExternalToolsMocks')]
          export async function main(argv) {
            state.externalToolsUpdateCalls.push([...argv])
            return state.externalToolsUpdateResult
          }
        `,
      }
    }
    if (url === 'mock:ext-tools-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateExternalToolsMocks')]
          export let PNPM_WORKSPACE_YAML = ${JSON.stringify(initialYamlPath)}
          state.setPnpmWorkspaceYaml = nextPath => {
            PNPM_WORKSPACE_YAML = nextPath
          }
        `,
      }
    }
    if (url === 'mock:ext-tools-repo') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateExternalToolsMocks')]
          export async function runRepoUpdate(name, options) {
            state.repoUpdateCalls.push({ name, options })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/update/external-tools.mts')
    ) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-script-output' }
      }
      if (specifier === '../setup/ai-clients.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-ai-clients' }
      }
      if (specifier === '../external-tools/update.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-updater' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-paths' }
      }
      if (specifier === './repo.mts') {
        return { shortCircuit: true, url: 'mock:ext-tools-repo' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { assertSoakDaysAgree, main, workspaceSoakDays } =
  await import('../../../../.vowen/scripts/update/external-tools.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(yamlPath: string = initialYamlPath): void {
  mockState.externalToolsUpdateCalls.length = 0
  mockState.externalToolsUpdateResult = 0
  mockState.logs.length = 0
  mockState.reconcileCalls = 0
  mockState.reconcileResult = 0
  mockState.repoUpdateCalls.length = 0
  mockState.scriptArgs = []
  mockState.setPnpmWorkspaceYaml(yamlPath)
}

function makeTempWorkspace(t: test.TestContext, yamlContent: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ext-tools-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const yamlPath = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(yamlPath, yamlContent, 'utf8')
  return yamlPath
}

test('workspaceSoakDays converts minimumReleaseAge minutes to whole days or undefined', t => {
  const withAge = makeTempWorkspace(t, 'minimumReleaseAge: 10080\n')
  assert.equal(workspaceSoakDays(withAge), 7)

  const withZero = makeTempWorkspace(t, 'minimumReleaseAge: 0\n')
  assert.equal(workspaceSoakDays(withZero), undefined)

  const withoutAge = makeTempWorkspace(t, 'packages:\n  - packages/*\n')
  assert.equal(workspaceSoakDays(withoutAge), undefined)
})

test('assertSoakDaysAgree allows matching or absent workspace policy and throws on mismatch', t => {
  const yamlPath = makeTempWorkspace(t, 'minimumReleaseAge: 10080\n')
  resetMocks(yamlPath)

  assert.doesNotThrow(() => assertSoakDaysAgree(7, undefined))
  assert.doesNotThrow(() => assertSoakDaysAgree(7, 7))

  assert.throws(
    () => assertSoakDaysAgree(5, 7),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /Soak window mismatch/)
      assert.match(
        err.message,
        /--soak-days 5; wanted 7 \(minimumReleaseAge 10080\)/,
      )
      assert.ok(err.message.includes(yamlPath))
      return true
    },
  )
})

test('main rejects unknown flags before running', async t => {
  const yamlPath = makeTempWorkspace(t, 'minimumReleaseAge: 10080\n')
  resetMocks(yamlPath)

  await assert.rejects(
    () => main(['--soak-days', '7', '--unknown']),
    /unrecognized flag --unknown/,
  )
  assert.equal(mockState.externalToolsUpdateCalls.length, 0)
})

test('main returns exit code 2 and logs error when --soak-days is missing or disagrees with workspace', async t => {
  const yamlPath = makeTempWorkspace(t, 'minimumReleaseAge: 10080\n')
  resetMocks(yamlPath)

  const missingCode = await main([])
  assert.equal(missingCode, 2)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(mockState.logs[0]?.message ?? '', /--soak-days/)
  assert.equal(mockState.externalToolsUpdateCalls.length, 0)

  resetMocks(yamlPath)
  const mismatchCode = await main(['--soak-days', '3'])
  assert.equal(mismatchCode, 2)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(mockState.logs[0]?.message ?? '', /Soak window mismatch/)
  assert.equal(mockState.externalToolsUpdateCalls.length, 0)
})

test('main applies updates, runs repo update, and reconciles managed AI clients by default', async t => {
  const yamlPath = makeTempWorkspace(t, 'minimumReleaseAge: 10080\n')
  resetMocks(yamlPath)
  mockState.reconcileResult = 4

  const code = await main(['--soak-days', '7'])
  assert.equal(code, 4)
  assert.deepEqual(mockState.externalToolsUpdateCalls, [['--apply']])
  assert.deepEqual(mockState.repoUpdateCalls, [
    { name: 'external-tools', options: { apply: true } },
  ])
  assert.equal(mockState.reconcileCalls, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('applying soak-cleared tool pins (soak 7d).'),
    ),
  )
})

test('main handles --dry-run and --force-soak flags without reconciling AI clients', async t => {
  const yamlPath = makeTempWorkspace(t, 'packages:\n  - packages/*\n')
  resetMocks(yamlPath)

  const dryRunCode = await main(['--soak-days', '14', '--dry-run'])
  assert.equal(dryRunCode, 0)
  assert.deepEqual(mockState.externalToolsUpdateCalls, [[]])
  assert.deepEqual(mockState.repoUpdateCalls, [
    { name: 'external-tools', options: { apply: false } },
  ])
  assert.equal(mockState.reconcileCalls, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('planning soak-cleared tool pins (soak 14d).'),
    ),
  )

  resetMocks(yamlPath)
  const forcedCode = await main([
    '--soak-days',
    '14',
    '--dry-run',
    '--force-soak',
  ])
  assert.equal(forcedCode, 0)
  assert.deepEqual(mockState.externalToolsUpdateCalls, [['--force-soak']])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('planning forced tool pins (soak 14d).'),
    ),
  )

  resetMocks(yamlPath)
  const applyForcedCode = await main(['--soak-days', '14', '--force-soak'])
  assert.equal(applyForcedCode, 0)
  assert.deepEqual(mockState.externalToolsUpdateCalls, [
    ['--apply', '--force-soak'],
  ])
  assert.equal(mockState.reconcileCalls, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('applying forced tool pins (soak 14d).'),
    ),
  )
})

test('main returns early when external-tools updater returns non-zero', async t => {
  const yamlPath = makeTempWorkspace(t, 'minimumReleaseAge: 10080\n')
  resetMocks(yamlPath)
  mockState.externalToolsUpdateResult = 3

  const code = await main(['--soak-days', '7'])
  assert.equal(code, 3)
  assert.equal(mockState.repoUpdateCalls.length, 0)
  assert.equal(mockState.reconcileCalls, 0)
})

test('CLI entrypoint runs main via isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ext-tools-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const yamlPath = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(yamlPath, 'minimumReleaseAge: 10080\n', 'utf8')
  const hookPath = path.join(dir, 'ext-tools-cli-hooks.mjs')
  const entryPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/update/external-tools.mts',
  )

  writeFileSync(
    hookPath,
    `
import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export const PNPM_WORKSPACE_YAML = ${JSON.stringify(yamlPath)}\`,
      }
    }
    if (url === 'mock:cli-updater') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export async function main() { return 0 }\`,
      }
    }
    if (url === 'mock:cli-repo') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export async function runRepoUpdate() {}\`,
      }
    }
    if (url === 'mock:cli-ai') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export async function reconcileManagedAiClients() { return 0 }\`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/update/external-tools.mts')
    ) {
      if (specifier === '../paths.mts') return { shortCircuit: true, url: 'mock:cli-paths' }
      if (specifier === '../external-tools/update.mts') return { shortCircuit: true, url: 'mock:cli-updater' }
      if (specifier === './repo.mts') return { shortCircuit: true, url: 'mock:cli-repo' }
      if (specifier === '../setup/ai-clients.mts') return { shortCircuit: true, url: 'mock:cli-ai' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const res = spawnSync(
    process.execPath,
    ['--import', hookPath, entryPath, '--soak-days', '7', '--dry-run'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /planning soak-cleared tool pins \(soak 7d\)/)
})

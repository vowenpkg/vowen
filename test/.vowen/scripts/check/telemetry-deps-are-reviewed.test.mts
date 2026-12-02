import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { TelemetryPayloadScanResult } from '../../../../.vowen/scripts/lib/telemetry-payload-scan.mts'
import type { TelemetryScanSurface } from '../../../../.vowen/scripts/lib/telemetry-scan.mts'

interface LoggerCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface TelemetryDepsMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  loggerCalls: LoggerCall[]
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  scanInstalledTelemetryPayloads: (
    repoRoot: string,
  ) => TelemetryPayloadScanResult
  scanRepoForTelemetry: (repoRoot: string) => string[]
  telemetryScanSurface: (repoRoot: string) => TelemetryScanSurface
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/telemetry-deps-are-reviewed.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const PAYLOAD_SCAN_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../lib/telemetry-payload-scan.mts'),
).href
const TELEMETRY_SCAN_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../lib/telemetry-scan.mts'),
).href
const MOCK_SYMBOL = Symbol.for('vowen.test.telemetryDepsAreReviewed.mocks')

const cleanPayloadResult = (): TelemetryPayloadScanResult => ({
  bytesScanned: 2 * 1024 * 1024,
  elapsedMs: 12,
  filesScanned: 5,
  filesSkippedTooLarge: 0,
  findings: [],
  installed: true,
  packagesScanned: 3,
  packagesTruncated: 0,
  storeDir: '/tmp/mock-repo/node_modules/.pnpm',
})

const cleanSurface = (): TelemetryScanSurface => ({
  externalToolsFiles: ['/tmp/mock-repo/.config/external-tools.json'],
  pnpmLockFiles: ['/tmp/mock-repo/pnpm-lock.yaml'],
  uvLockFiles: ['/tmp/mock-repo/uv.lock'],
})

const state: TelemetryDepsMockState = {
  debugCalls: [],
  loggerCalls: [],
  runMainCalls: [],
  scanInstalledTelemetryPayloads: cleanPayloadResult,
  scanRepoForTelemetry: () => [],
  telemetryScanSurface: cleanSurface,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.telemetryDepsAreReviewed.mocks')]
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.telemetryDepsAreReviewed.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ args, namespaces })
}
`)

const PATHS_MOCK_URL = inlineModule(`
export const REPO_ROOT = '/tmp/mock-repo'
`)

const PAYLOAD_SCAN_MOCK_URL = inlineModule(`
export { unreviewedPayloadFindings } from ${JSON.stringify(PAYLOAD_SCAN_URL)}
const state = globalThis[Symbol.for('vowen.test.telemetryDepsAreReviewed.mocks')]
export function scanInstalledTelemetryPayloads(repoRoot) {
  return state.scanInstalledTelemetryPayloads(repoRoot)
}
`)

const TELEMETRY_SCAN_MOCK_URL = inlineModule(`
export { REVIEWED_TELEMETRY } from ${JSON.stringify(TELEMETRY_SCAN_URL)}
const state = globalThis[Symbol.for('vowen.test.telemetryDepsAreReviewed.mocks')]
export function scanRepoForTelemetry(repoRoot) {
  return state.scanRepoForTelemetry(repoRoot)
}
export function telemetryScanSurface(repoRoot) {
  return state.telemetryScanSurface(repoRoot)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.telemetryDepsAreReviewed.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../lib/telemetry-payload-scan.mts') {
        return { shortCircuit: true, url: PAYLOAD_SCAN_MOCK_URL }
      }
      if (specifier === '../lib/telemetry-scan.mts') {
        return { shortCircuit: true, url: TELEMETRY_SCAN_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const mod =
  await import('../../../../.vowen/scripts/check/telemetry-deps-are-reviewed.mts')

describe('telemetry-deps-are-reviewed', () => {
  beforeEach(() => {
    state.debugCalls = []
    state.loggerCalls = []
    state.scanInstalledTelemetryPayloads = cleanPayloadResult
    state.scanRepoForTelemetry = () => []
    state.telemetryScanSurface = cleanSurface
  })

  it('passes cleanly when both arms succeed in default and --quiet modes', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    process.argv = ['node', SCRIPT_PATH]
    process.exitCode = undefined
    assert.equal(mod.main(), 0)
    assert.equal(process.exitCode, undefined)
    assert.equal(state.loggerCalls.length, 0)
    assert.equal(state.debugCalls.length, 2)
    assert.match(
      String(state.debugCalls[0]?.args[0] ?? ''),
      /across 3 lockfile/u,
    )
    assert.match(String(state.debugCalls[1]?.args[0] ?? ''), /2\.0 MiB/u)

    state.debugCalls = []
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    assert.equal(mod.main(), 0)
    assert.equal(state.debugCalls.length, 0)
  })

  it('warns and passes when pnpm store is not installed', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    state.scanInstalledTelemetryPayloads = () => ({
      ...cleanPayloadResult(),
      installed: false,
      packagesScanned: 0,
    })

    process.argv = ['node', SCRIPT_PATH, '--quiet']
    process.exitCode = undefined
    assert.equal(mod.main(), 0)
    assert.equal(process.exitCode, undefined)
    assert.equal(state.loggerCalls.length, 1)
    assert.equal(state.loggerCalls[0]?.level, 'warn')
    assert.match(state.loggerCalls[0]?.message ?? '', /payload arm SKIPPED/u)
  })

  it('fails on vacuous payload scan (0 packages scanned)', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    state.scanInstalledTelemetryPayloads = () => ({
      ...cleanPayloadResult(),
      installed: true,
      packagesScanned: 0,
    })

    process.argv = ['node', SCRIPT_PATH, '--quiet']
    process.exitCode = undefined
    assert.equal(mod.main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.loggerCalls[0]?.level, 'fail')
    assert.match(
      state.loggerCalls[0]?.message ?? '',
      /payload arm scanned 0 packages/u,
    )
  })

  it('fails and reports unreviewed bundled telemetry payload findings', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    state.scanInstalledTelemetryPayloads = () => ({
      ...cleanPayloadResult(),
      findings: [
        {
          baselineKey: 'evil-cli::posthog-key',
          file: 'node_modules/evil-cli/dist/index.js',
          kind: 'key',
          packageName: 'evil-cli',
          packageVersion: '1.2.3',
          redacted: 'phc_abcd…(len 16)',
          shapeId: 'posthog-key',
          vendor: 'PostHog',
        },
      ],
    })

    process.argv = ['node', SCRIPT_PATH, '--quiet']
    process.exitCode = undefined
    assert.equal(mod.main(), 1)
    assert.equal(process.exitCode, 1)
    const text = state.loggerCalls.map(c => c.message).join('\n')
    assert.match(text, /bundled telemetry shape\(s\) found/u)
    assert.match(text, /evil-cli@1\.2\.3 \[posthog-key\] PostHog/u)
    assert.match(text, /in node_modules\/evil-cli\/dist\/index\.js/u)
  })

  it('fails on vacuous dep surface (0 files) while still running payload arm', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    let repoScanned = false
    state.telemetryScanSurface = () => ({
      externalToolsFiles: [],
      pnpmLockFiles: [],
      uvLockFiles: [],
    })
    state.scanRepoForTelemetry = () => {
      repoScanned = true
      return []
    }

    process.argv = ['node', SCRIPT_PATH, '--quiet']
    process.exitCode = undefined
    assert.equal(mod.main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(repoScanned, false)
    assert.match(state.loggerCalls[0]?.message ?? '', /scanned 0 files/u)
  })

  it('fails on unreviewed SDK names and accumulates failures across both arms', t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    state.scanRepoForTelemetry = () => ['posthog-node', '@sentry/node']

    process.argv = ['node', SCRIPT_PATH]
    process.exitCode = undefined
    assert.equal(mod.main(), 1)
    assert.equal(process.exitCode, 1)
    const text = state.loggerCalls.map(c => c.message).join('\n')
    assert.match(text, /telemetry \/ analytics SDK\(s\) present/u)
    assert.match(text, /posthog-node/u)
    assert.match(text, /@sentry\/node/u)
  })

  it('registers entrypoint with runMain and invokes main callback', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.match(entry.meta.describe, /unreviewed telemetry/u)
    assert.match(entry.meta.help, /telemetry-deps-are-reviewed\.mts/u)
    assert.equal(entry.meta.json, 'result')

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    process.exitCode = undefined
    assert.equal(entry.fn(), 0)
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /unreviewed telemetry/u)
  })
})

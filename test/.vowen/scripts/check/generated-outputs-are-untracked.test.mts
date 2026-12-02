import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LogEntry {
  readonly level: 'fail' | 'log'
  readonly message: string
}

interface SpawnCall {
  readonly args: readonly string[]
  readonly cmd: string
  readonly options: unknown
}

interface OutputsUntrackedMockState {
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setHookBundlePath: (next: string) => void
  spawnCalls: SpawnCall[]
  spawnImpl: (
    cmd: string,
    args: readonly string[],
    options?: unknown,
  ) => Promise<{ stdout?: string | undefined }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/generated-outputs-are-untracked.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.generatedOutputsAreUntrackedMocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-outputs-untracked-'))
const defaultHookBundlePath = path.join(
  tmpBase,
  '.claude/hooks/vowen/_dist/vowen-pack.generated.cjs',
)

const mockState: OutputsUntrackedMockState = {
  logs: [],
  repoRoot: tmpBase,
  runMainCalls: [],
  setHookBundlePath: () => {},
  spawnCalls: [],
  spawnImpl: async () => ({ stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.generatedOutputsAreUntrackedMocks')]
export const REPO_ROOT = state.repoRoot
export const DIST_DIR = path.join(REPO_ROOT, '.claude/hooks/vowen/_dist')
export let HOOK_BUNDLE_PATH = path.join(DIST_DIR, 'vowen-pack.generated.cjs')
export const SNAPSHOT_BUNDLE_PATH = path.join(DIST_DIR, 'vowen-pack.snapshot.generated.cjs')
export const EXCLUDED_BUNDLE_PATH = path.join(DIST_DIR, 'vowen-pack.excluded.generated.cjs')
export const DISPATCH_TABLE_PATH = path.join(REPO_ROOT, '.claude/hooks/vowen/_shared/dispatch-table.generated.mts')
export const DISPATCH_TABLE_SNAPSHOT_PATH = path.join(REPO_ROOT, '.claude/hooks/vowen/_shared/dispatch-table.snapshot.generated.mts')
export const DISPATCH_TABLE_EXCLUDED_PATH = path.join(REPO_ROOT, '.claude/hooks/vowen/_shared/dispatch-table.excluded.generated.mts')
export const DISPATCH_MANIFEST_PATH = path.join(REPO_ROOT, '.claude/hooks/vowen/_shared/dispatch-manifest.generated.json')
export const HOOK_VALIDATORS_PATH = path.join(REPO_ROOT, '.claude/hooks/vowen/_shared/validators.generated.mts')
export const OXLINT_PLUGIN_BUNDLE_PATH = path.join(REPO_ROOT, '.config/vowen/oxlint-plugin.generated.mjs')
export const ATA_VALIDATORS_PATH = path.join(REPO_ROOT, '.vowen/scripts/lib/ata-validators.generated.cjs')
state.setHookBundlePath = next => {
  HOOK_BUNDLE_PATH = next
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedOutputsAreUntrackedMocks')]
export function spawn(cmd, args, options) {
  state.spawnCalls.push({ cmd, args, options })
  return state.spawnImpl(cmd, args, options)
}
`)

const LOGGER_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedOutputsAreUntrackedMocks')]
export function getScriptLogger() {
  return {
    log: message => state.logs.push({ level: 'log', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedOutputsAreUntrackedMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: LOGGER_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/generated-outputs-are-untracked.mts')

const {
  SANCTIONED_TRACKED_SEEDS,
  collectGeneratedNamingViolations,
  collectGeneratedTrackingViolations,
  generatedNamedOutputs,
  outputTail,
} = mod

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.logs = []
  mockState.spawnCalls = []
  mockState.spawnImpl = async () => ({ stdout: '' })
  mockState.setHookBundlePath(defaultHookBundlePath)
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tmpBase, { force: true, recursive: true })
})

async function runScriptMain(): Promise<void> {
  const entry = mockState.runMainCalls[0]
  assert.ok(entry)
  await entry.fn()
}

describe('generated-outputs-are-untracked', () => {
  it('outputTail normalizes paths relative to REPO_ROOT', () => {
    assert.equal(
      outputTail(path.join(tmpBase, '.claude', 'hooks', 'vowen', '_dist')),
      '.claude/hooks/vowen/_dist',
    )
  })

  it('collectGeneratedNamingViolations flags non-generated or dot-prefixed names sorted', () => {
    const bad = collectGeneratedNamingViolations([
      'a/valid.generated.ts',
      'b/.generated.cjs',
      'c/plain.mjs',
    ])
    assert.deepEqual(bad, ['b/.generated.cjs', 'c/plain.mjs'])
  })

  it('generatedNamedOutputs returns the ten named generated artifact paths', () => {
    assert.equal(generatedNamedOutputs().length, 10)
    assert.deepEqual(
      collectGeneratedNamingViolations(generatedNamedOutputs()),
      [],
    )
  })

  it('collectGeneratedTrackingViolations detects dir and file outputs while allowing seeds', () => {
    const violations = collectGeneratedTrackingViolations(
      [
        'scripts/repo/bootstrap/vowen.mjs',
        'template/base/universal/.npmrc',
        '.claude\\hooks\\vowen\\_dist\\vowen-pack.generated.cjs',
        '.claude/hooks/vowen/_dist/vowen-pack.excluded.generated.cjs',
        'template/base/universal/.claude/hooks/vowen/_dist/extra.js',
        '.config/vowen/oxlint-plugin.generated.mjs',
        'template/base/universal/.claude/hooks/vowen/_shared/dispatch-manifest.generated.json',
        'src/index.ts',
      ],
      {
        outputDirTails: ['.claude/hooks/vowen/_dist'],
        outputFileTails: [
          '.config/vowen/oxlint-plugin.generated.mjs',
          '.claude/hooks/vowen/_shared/dispatch-manifest.generated.json',
        ],
        seedTails: SANCTIONED_TRACKED_SEEDS,
      },
    )
    assert.deepEqual(violations, [
      '.claude/hooks/vowen/_dist/vowen-pack.excluded.generated.cjs',
      '.config/vowen/oxlint-plugin.generated.mjs',
      'template/base/universal/.claude/hooks/vowen/_dist/extra.js',
      'template/base/universal/.claude/hooks/vowen/_shared/dispatch-manifest.generated.json',
    ])
  })

  it('entrypoint fails immediately when a generated named output violates naming convention', async () => {
    mockState.setHookBundlePath(path.join(tmpBase, 'bad-name.cjs'))
    await runScriptMain()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.spawnCalls.length, 0)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /GENERATED_ARTIFACT_NAME: invalid generated output names/,
    )
  })

  it('entrypoint fails open with exitCode 0 when git spawn rejects', async () => {
    mockState.spawnImpl = async () => {
      throw new Error('git missing')
    }

    await runScriptMain()

    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [])
  })

  it('entrypoint passes when git returns clean or undefined stdout and honors --quiet', async () => {
    mockState.spawnImpl = async () => ({
      stdout: 'src/app.ts\nscripts/repo/bootstrap/vowen.mjs\n',
    })
    process.argv = ['node', SCRIPT_PATH]
    await runScriptMain()

    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'log')
    assert.match(mockState.logs[0]?.message ?? '', /no build output is tracked/)

    mockState.logs = []
    mockState.spawnImpl = async () => ({ stdout: undefined })
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    await runScriptMain()

    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [])
  })

  it('entrypoint fails and prints each tracked build output violation', async () => {
    mockState.spawnImpl = async () => ({
      stdout: [
        '.config/vowen/oxlint-plugin.generated.mjs',
        '.claude/hooks/vowen/_dist/stray.js',
        '',
      ].join('\r\n'),
    })

    await runScriptMain()

    assert.equal(process.exitCode, 1)
    const fails = mockState.logs.filter(l => l.level === 'fail')
    assert.equal(fails.length, 4)
    assert.match(fails[0]?.message ?? '', /2 build output\(s\) are git-tracked/)
    assert.match(
      fails[1]?.message ?? '',
      /\.claude\/hooks\/vowen\/_dist\/stray\.js/,
    )
    assert.match(
      fails[2]?.message ?? '',
      /\.config\/vowen\/oxlint-plugin\.generated\.mjs/,
    )
    assert.match(fails[3]?.message ?? '', /git rm --cached/)
  })
})

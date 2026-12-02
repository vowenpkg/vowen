import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import { nodeModulesBinPath } from '../../../../.vowen/scripts/paths.mts'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnSyncResultLike {
  error?: Error
  signal?: NodeJS.Signals | null
  status: number | null
  stderr?: string | Buffer
  stdout?: string | Buffer
}

interface LintRunMockState {
  isAgent: () => boolean
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
  workflowNameDiagnostics: (options?: {
    files?: readonly string[] | undefined
  }) => string[]
}

const RUN_SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/run.mts', import.meta.url),
)
const RUN_SCRIPT_URL = pathToFileURL(RUN_SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.lint.run.mocks')

const state: LintRunMockState = {
  isAgent: () => false,
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ signal: null, status: 0, stderr: '', stdout: '' }),
  workflowNameDiagnostics: () => [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.run.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const AGENTS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.run.mocks')]
export function isAgent() {
  return state.isAgent()
}
`)

const WORKFLOW_NAMES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lint.run.mocks')]
export function workflowNameDiagnostics(options) {
  return state.workflowNameDiagnostics(options)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_SCRIPT_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../env/agents.mts') {
        return { shortCircuit: true, url: AGENTS_MOCK_URL }
      }
      if (specifier === './workflow-names.mts') {
        return { shortCircuit: true, url: WORKFLOW_NAMES_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const {
  DOGFOOD_CONFIG,
  absentRuleActivationHint,
  createLintRunners,
  oxlintIgnoreArgs,
  pickOxlintConfig,
} = await import('../../../../.vowen/scripts/lint/run.mts')

const OXLINT_BIN = nodeModulesBinPath('oxlint')
const OXFMT_BIN = nodeModulesBinPath('oxfmt')
const MARKDOWNLINT_BIN = nodeModulesBinPath('markdownlint-cli2')
const TSRS_LINT_BIN = nodeModulesBinPath('tsrs-lint')

function resetState(): void {
  state.isAgent = () => false
  state.spawnSyncCalls = []
  state.spawnSyncHandler = () => ({
    signal: null,
    status: 0,
    stderr: '',
    stdout: '',
  })
  state.workflowNameDiagnostics = () => []
}

function withTempWorkspace(t: test.TestContext): string {
  resetState()
  const prevCwd = process.cwd()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-run-test-'))
  process.chdir(dir)
  t.after(() => {
    process.chdir(prevCwd)
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function writeWorkspaceFile(
  root: string,
  relPath: string,
  content = '',
): string {
  const full = path.join(root, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
  return full
}

function captureLogger(t: test.TestContext) {
  const logger = getDefaultLogger()
  const errors: unknown[][] = []
  const logs: unknown[][] = []
  const writes: string[] = []
  t.mock.method(logger, 'error', (...args: unknown[]) => {
    errors.push(args)
    return logger
  })
  t.mock.method(logger, 'log', (...args: unknown[]) => {
    logs.push(args)
    return logger
  })
  t.mock.method(logger, 'write', (text: string) => {
    writes.push(text)
    return logger
  })
  return { errors, logs, writes }
}

function makeContext(
  overrides: Partial<{
    fix: boolean
    log: (msg: string) => void
    quiet: boolean
    stdio: 'inherit' | 'pipe'
    useShell: boolean
  }> = {},
) {
  const messages: string[] = []
  return {
    context: {
      fix: false,
      log: (msg: string) => {
        messages.push(msg)
      },
      quiet: false,
      stdio: 'inherit' as const,
      useShell: false,
      ...overrides,
    },
    messages,
  }
}

test('absentRuleActivationHint returns undefined for normal diagnostics and hint for socket plugin drift', () => {
  assert.equal(absentRuleActivationHint('plain lint violation'), undefined)
  const hint = absentRuleActivationHint(
    "Rule 'foo' not found in plugin 'socket'",
  )
  assert.ok(hint?.includes('oxlint refused the CONFIG'))
  assert.ok(hint?.includes('commit-sync/run.mts'))
})

test('pickOxlintConfig follows precedence and falls back to shared vowen config', t => {
  const dir = withTempWorkspace(t)
  assert.equal(
    pickOxlintConfig(),
    path.join('.config', 'vowen', 'oxlintrc.json'),
  )

  writeWorkspaceFile(dir, '.config/vowen/oxlintrc.json', '{}\n')
  assert.equal(
    pickOxlintConfig(),
    path.join('.config', 'vowen', 'oxlintrc.json'),
  )

  writeWorkspaceFile(dir, '.config/repo/oxlintrc.json', '{}\n')
  assert.equal(
    pickOxlintConfig(),
    path.join('.config', 'repo', 'oxlintrc.json'),
  )

  writeWorkspaceFile(dir, '.config/vowen/oxlint.config.mts', 'export {}\n')
  assert.equal(
    pickOxlintConfig(),
    path.join('.config', 'vowen', 'oxlint.config.mts'),
  )

  writeWorkspaceFile(dir, '.config/repo/oxlint.config.mts', 'export {}\n')
  assert.equal(
    pickOxlintConfig(),
    path.join('.config', 'repo', 'oxlint.config.mts'),
  )
})

test('oxlintIgnoreArgs resolves json and mts configs, handles invalid/non-array configs, and emits segment globs', t => {
  const dir = withTempWorkspace(t)

  // Missing .json and missing .mts fallbacks return [].
  assert.deepEqual(oxlintIgnoreArgs('.config/missing.json'), [])
  assert.deepEqual(oxlintIgnoreArgs('.config/repo/oxlint.config.mts'), [])

  // Invalid JSON returns [].
  writeWorkspaceFile(dir, '.config/bad.json', '{not-json')
  assert.deepEqual(oxlintIgnoreArgs('.config/bad.json'), [])

  // Non-plain-object JSON and non-array ignorePatterns return [].
  writeWorkspaceFile(dir, '.config/array.json', '["x"]\n')
  assert.deepEqual(oxlintIgnoreArgs('.config/array.json'), [])
  writeWorkspaceFile(
    dir,
    '.config/non-array.json',
    JSON.stringify({ ignorePatterns: 'dist' }),
  )
  assert.deepEqual(oxlintIgnoreArgs('.config/non-array.json'), [])

  // .mts falls back to vowen base `.config/vowen/oxlintrc.json` when sibling is absent.
  writeWorkspaceFile(
    dir,
    '.config/vowen/oxlintrc.json',
    JSON.stringify({
      ignorePatterns: ['custom-dist', 42, 'custom-dist', '#comment'],
    }),
  )
  const baseArgs = oxlintIgnoreArgs('.config/repo/oxlint.config.mts')
  assert.equal(baseArgs[0], '--ignore-path')
  const baseBody = readFileSync(baseArgs[1]!, 'utf8')
  assert.ok(baseBody.includes('custom-dist'))
  assert.ok(baseBody.includes('**/build/**'))

  // .mts prefers sibling `oxlintrc.json` when present.
  writeWorkspaceFile(
    dir,
    '.config/repo/oxlintrc.json',
    JSON.stringify({ ignorePatterns: ['repo-only'] }),
  )
  const siblingArgs = oxlintIgnoreArgs('.config/repo/oxlint.config.mts')
  assert.equal(siblingArgs[0], '--ignore-path')
  const siblingBody = readFileSync(siblingArgs[1]!, 'utf8')
  assert.ok(siblingBody.includes('repo-only'))
  assert.ok(!siblingBody.includes('custom-dist'))
})

test('quiet stdio forwarding logs stderr, stdout on failure or oxlint, spawn errors, and silent failures', t => {
  withTempWorkspace(t)
  const { errors, writes } = captureLogger(t)
  const { context } = makeContext({ quiet: true, stdio: 'pipe' })
  const { runFiles } = createLintRunners(context)

  // Case 1: oxfmt fails silently with signal + error -> reportSilentLintFailure.
  state.spawnSyncHandler = () => ({
    error: new Error('spawn failed'),
    signal: 'SIGKILL',
    status: null,
    stderr: '',
    stdout: '',
  })
  assert.equal(runFiles(['src/a.ts']), 1)
  assert.ok(errors.some(args => args[0] instanceof Error))
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('Lint subprocess failed silently') &&
        args[0].includes('status none') &&
        args[0].includes('signal SIGKILL') &&
        args[0].includes('spawn error spawn failed'),
    ),
  )

  // Case 2: silent failure with numeric status, no signal, no error.
  errors.length = 0
  state.spawnSyncHandler = () => ({
    signal: null,
    status: 2,
    stderr: '',
    stdout: '',
  })
  assert.equal(runFiles(['src/a.ts']), 1)
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('status 2, signal none, spawn error none'),
    ),
  )

  // Case 3: oxfmt succeeds with stdout + Buffer stderr -> stderr forwarded, stdout suppressed.
  errors.length = 0
  writes.length = 0
  state.spawnSyncHandler = call => {
    if (call.command === OXFMT_BIN) {
      return {
        signal: null,
        status: 0,
        stderr: Buffer.from('fmt warning\r\n'),
        stdout: 'fmt routine output\n',
      }
    }
    // oxlint succeeds with stdout warning -> oxlint stdout IS forwarded even on status 0.
    return {
      signal: null,
      status: 0,
      stderr: '',
      stdout: 'src/a.ts:1:1: warning\n',
    }
  }
  assert.equal(runFiles(['src/a.ts']), 0)
  assert.deepEqual(errors, [['fmt warning']])
  assert.deepEqual(writes, ['src/a.ts:1:1: warning\n'])

  // Case 4: oxfmt fails with stdout -> stdout IS forwarded when status !== 0.
  errors.length = 0
  writes.length = 0
  state.spawnSyncHandler = () => ({
    signal: null,
    status: 1,
    stderr: 'err\n',
    stdout: 'bad format\n',
  })
  assert.equal(runFiles(['src/a.ts']), 1)
  assert.deepEqual(errors, [['err']])
  assert.deepEqual(writes, ['bad format\n'])
})

test('runOxfmt handles check failures, fix convergence loop, and oscillation failure', t => {
  withTempWorkspace(t)
  const { errors } = captureLogger(t)

  // Check mode failure.
  const checkRunners = createLintRunners(makeContext().context)
  state.spawnSyncHandler = () => ({ status: 1, stderr: '', stdout: '' })
  assert.equal(checkRunners.runFiles(['src/a.ts']), 1)

  // Fix mode: format command itself fails -> immediate 1.
  const fixRunners = createLintRunners(makeContext({ fix: true }).context)
  state.spawnSyncHandler = call =>
    call.command === OXFMT_BIN && call.args.includes('--write')
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(fixRunners.runFiles(['src/a.ts']), 1)

  // Fix mode: pass 1 check fails, pass 2 check passes -> converges to 0.
  let checkCount = 0
  state.spawnSyncCalls = []
  state.spawnSyncHandler = call => {
    if (call.command === OXFMT_BIN && call.args.includes('--check')) {
      checkCount += 1
      return { status: checkCount === 1 ? 1 : 0, stderr: '', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(fixRunners.runFiles(['src/a.ts']), 0)
  assert.equal(checkCount, 2)

  // Fix mode: check never passes within FORMAT_MAX_PASSES (3) -> logs oscillation error.
  errors.length = 0
  state.spawnSyncHandler = call =>
    call.command === OXFMT_BIN && call.args.includes('--check')
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(fixRunners.runFiles(['src/a.ts']), 1)
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('oxfmt did not converge after 3 format passes'),
    ),
  )
})

test('runOxlint covers fixpoint loop, final gate fallback, absent rule probe, and probe exceptions', t => {
  withTempWorkspace(t)
  const { errors } = captureLogger(t)

  // Fix mode: verify succeeds on pass 1 -> returns 0 without extra gate call.
  const fixRunners = createLintRunners(makeContext({ fix: true }).context)
  assert.equal(fixRunners.runFiles(['src/a.ts']), 0)
  const oxlintCalls = state.spawnSyncCalls.filter(
    call => call.command === OXLINT_BIN,
  )
  assert.equal(oxlintCalls.length, 2)
  assert.ok(oxlintCalls[0]!.args.includes('--fix'))
  assert.ok(!oxlintCalls[1]!.args.includes('--fix'))

  // Fix mode: verify fails all 4 passes, final gate succeeds -> returns 0.
  let gatePhase = 0
  state.spawnSyncCalls = []
  state.spawnSyncHandler = call => {
    if (call.command === OXLINT_BIN && !call.args.includes('--fix')) {
      gatePhase += 1
      return { status: gatePhase <= 4 ? 1 : 0, stderr: '', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(fixRunners.runFiles(['src/a.ts']), 0)
  assert.equal(gatePhase, 5)

  // Non-fix: oxlint fails and probe reports absent rule via stdout -> logs hint.
  const checkRunners = createLintRunners(makeContext().context)
  errors.length = 0
  state.spawnSyncHandler = call => {
    if (call.command === OXLINT_BIN) {
      if (call.options['encoding'] === 'utf8') {
        return {
          status: 1,
          stderr: undefined,
          stdout: "Rule 'x' not found in plugin 'socket'",
        }
      }
      return { status: 1, stderr: '', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(checkRunners.runFiles(['src/a.ts']), 1)
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('oxlint refused the CONFIG'),
    ),
  )

  // Non-fix: probe returns normal violation (no hint) and probe throwing is caught.
  errors.length = 0
  state.spawnSyncHandler = call => {
    if (call.command === OXLINT_BIN) {
      if (call.options['encoding'] === 'utf8') {
        return { status: 1, stderr: 'ordinary error', stdout: '' }
      }
      return { status: 1, stderr: '', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(checkRunners.runFiles(['src/a.ts']), 1)
  assert.equal(errors.length, 0)

  state.spawnSyncHandler = call => {
    if (call.command === OXLINT_BIN) {
      if (call.options['encoding'] === 'utf8') {
        throw new Error('probe crashed')
      }
      return { status: 1, stderr: '', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(checkRunners.runFiles(['src/a.ts']), 1)
})

test('runAll exercises type-aware env defaults/overrides, template payload, plugin check, dogfood, and markdown', t => {
  const dir = withTempWorkspace(t)
  const { errors, logs } = captureLogger(t)
  const { context } = makeContext({ fix: false, quiet: false })
  const runners = createLintRunners(context)

  writeWorkspaceFile(dir, '.config/oxlintrc.json', '{}\n')
  writeWorkspaceFile(dir, '.vowen/scripts/x.mts', 'export {}\n')
  writeWorkspaceFile(dir, 'scripts/vowen/check/oxlint-plugin-loads.mts', '')
  writeWorkspaceFile(dir, DOGFOOD_CONFIG, '{}\n')
  writeWorkspaceFile(dir, 'template/base/a.mts', 'export {}\n')
  writeWorkspaceFile(dir, '.config/.markdownlint-cli2.jsonc', '{}\n')

  // Happy path with unset OXLINT_TSGOLINT_PATH / TSRS_FAST -> uses defaults.
  withEnvSync({ OXLINT_TSGOLINT_PATH: undefined, TSRS_FAST: undefined }, () => {
    assert.equal(runners.runAll(), 0)
  })
  const typeAwareCall = state.spawnSyncCalls.find(
    call => call.command === OXLINT_BIN && call.args.includes('--type-aware'),
  )
  assert.ok(typeAwareCall)
  const env = typeAwareCall.options['env'] as Record<string, string>
  assert.equal(env['OXLINT_TSGOLINT_PATH'], TSRS_LINT_BIN)
  assert.equal(env['TSRS_FAST'], '1')
  assert.ok(
    logs.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('Running oxlint on vowen-self dogfood paths'),
    ),
  )

  // Override OXLINT_TSGOLINT_PATH and TSRS_FAST via env.
  state.spawnSyncCalls = []
  withEnvSync({ OXLINT_TSGOLINT_PATH: '/custom/tsrs', TSRS_FAST: '0' }, () => {
    assert.equal(runners.runAll(), 0)
  })
  const overrideCall = state.spawnSyncCalls.find(
    call => call.command === OXLINT_BIN && call.args.includes('--type-aware'),
  )
  const overrideEnv = overrideCall!.options['env'] as Record<string, string>
  assert.equal(overrideEnv['OXLINT_TSGOLINT_PATH'], '/custom/tsrs')
  assert.equal(overrideEnv['TSRS_FAST'], '0')

  // Failure propagation at each gate in runAll:
  // 1. oxfmt fails
  state.spawnSyncHandler = call =>
    call.command === OXFMT_BIN
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)

  // 2. workflow names fail
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  state.workflowNameDiagnostics = () => ['bad workflow name']
  assert.equal(runners.runAll(), 1)
  assert.ok(errors.some(args => args[0] === 'bad workflow name'))
  state.workflowNameDiagnostics = () => []

  // 3. whole-tree oxlint fails
  state.spawnSyncHandler = call =>
    call.command === OXLINT_BIN && call.args.includes('--type-aware')
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)

  // 4. template payload oxlint fails
  state.spawnSyncHandler = call =>
    call.command === OXLINT_BIN && call.args.includes('.vowen/scripts')
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)

  // 5. plugin check fails
  state.spawnSyncHandler = call =>
    call.command === process.execPath &&
    call.args[0] ===
      path.join('scripts', 'vowen', 'check', 'oxlint-plugin-loads.mts')
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)

  // 6. dogfood fails
  state.spawnSyncHandler = call =>
    call.command === OXLINT_BIN && call.args.includes(DOGFOOD_CONFIG)
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)

  // 7. markdownlint fails (status != 0) and times out (signal)
  state.spawnSyncHandler = call =>
    call.command === MARKDOWNLINT_BIN
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)

  errors.length = 0
  state.spawnSyncHandler = call =>
    call.command === MARKDOWNLINT_BIN
      ? { signal: 'SIGTERM', status: null, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runAll(), 1)
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('markdownlint-cli2 timed out'),
    ),
  )
})

test('runDogfood covers generator missing/success/failure, missing template path, and fix mode failure', t => {
  const dir = withTempWorkspace(t)
  const { errors, logs } = captureLogger(t)
  const checkRunners = createLintRunners(makeContext({ quiet: true }).context)

  // No dogfood config and no generator -> skips cleanly.
  assert.equal(checkRunners.runAll(), 0)

  // Generator exists, returns status 1 -> fails loud.
  writeWorkspaceFile(dir, 'scripts/repo/gen/dogfood-oxlint-config.mts', '')
  state.spawnSyncHandler = call =>
    call.command === process.execPath
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(checkRunners.runAll(), 1)
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('Dogfood config regeneration failed'),
    ),
  )

  // Generator exits 0 but does NOT write DOGFOOD_CONFIG -> still fails loud.
  errors.length = 0
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  assert.equal(checkRunners.runAll(), 1)
  assert.ok(
    errors.some(
      args =>
        typeof args[0] === 'string' &&
        args[0].includes('Dogfood config regeneration failed'),
    ),
  )

  // Generator exits 0 AND writes DOGFOOD_CONFIG, but `template` dir is absent -> continues & passes.
  state.spawnSyncHandler = call => {
    if (
      call.command === process.execPath &&
      call.args[0] === 'scripts/repo/gen/dogfood-oxlint-config.mts'
    ) {
      writeWorkspaceFile(dir, DOGFOOD_CONFIG, '{}\n')
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(checkRunners.runAll(), 0)
  // Quiet mode skips the dogfood logger.log call.
  assert.equal(logs.length, 0)

  // With `template` present + fix: true, dogfood adds --fix and records failure across loop.
  writeWorkspaceFile(dir, 'template/a.mts', 'export {}\n')
  const fixRunners = createLintRunners(makeContext({ fix: true }).context)
  state.spawnSyncHandler = call =>
    call.command === OXLINT_BIN && call.args.includes(DOGFOOD_CONFIG)
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(fixRunners.runAll(), 1)
  const dogfoodCall = state.spawnSyncCalls.find(
    call => call.command === OXLINT_BIN && call.args.includes(DOGFOOD_CONFIG),
  )
  assert.ok(dogfoodCall?.args.includes('--fix'))
})

test('runFiles covers empty scope, workflow/markdown-only scopes, payload paths, plugin failure, and fix markdown', t => {
  const dir = withTempWorkspace(t)
  captureLogger(t)
  const { context, messages } = makeContext({ fix: false })
  const runners = createLintRunners(context)

  // Empty scope -> skips with notice.
  assert.equal(runners.runFiles([]), 0)
  assert.ok(messages.includes('No lintable files; skipping.'))

  // Format fails -> returns 1.
  state.spawnSyncHandler = call =>
    call.command === OXFMT_BIN
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runFiles(['src/a.ts']), 1)

  // Workflow diagnostics fail -> returns 1.
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  state.workflowNameDiagnostics = () => ['workflow bad']
  assert.equal(runners.runFiles(['src/a.ts']), 1)
  state.workflowNameDiagnostics = () => []

  // No lintable JS/TS files, only nameFiles -> returns 0 without running oxlint or markdown.
  state.spawnSyncCalls = []
  assert.equal(
    runners.runFiles([], {
      formatFiles: [],
      nameFiles: ['.github/workflows/ci.yml'],
    }),
    0,
  )
  assert.equal(state.spawnSyncCalls.length, 0)

  // No JS/TS files, only markdownFiles (with config present) -> runs markdownlint only.
  writeWorkspaceFile(dir, '.config/.markdownlint-cli2.jsonc', '{}\n')
  assert.equal(runners.runFiles([], { markdownFiles: ['README.md'] }), 0)
  assert.ok(
    state.spawnSyncCalls.some(
      call =>
        call.command === MARKDOWNLINT_BIN && call.args.includes('README.md'),
    ),
  )

  // Template payload file in scope failing -> returns 1.
  state.spawnSyncHandler = call =>
    call.command === OXLINT_BIN &&
    call.args.includes('.vowen/scripts/a.mts') &&
    call.args.includes('--ignore-pattern')
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  // First oxlint call fails if matching, so target only the payload pass (second oxlint call).
  let oxlintCount = 0
  state.spawnSyncHandler = call => {
    if (call.command === OXLINT_BIN) {
      oxlintCount += 1
      return { status: oxlintCount === 2 ? 1 : 0, stderr: '', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(runners.runFiles(['.vowen/scripts/a.mts']), 1)

  // Plugin check failing in runFiles -> returns 1.
  writeWorkspaceFile(dir, 'scripts/vowen/check/oxlint-plugin-loads.mts', '')
  state.spawnSyncHandler = call =>
    call.command === process.execPath
      ? { status: 1, stderr: '', stdout: '' }
      : { status: 0, stderr: '', stdout: '' }
  assert.equal(runners.runFiles(['src/a.ts']), 1)

  // Fix mode with JS + markdown files -> passes --fix to markdownlint and returns 0.
  const fixRunners = createLintRunners(makeContext({ fix: true }).context)
  state.spawnSyncCalls = []
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  assert.equal(
    fixRunners.runFiles(['src/a.ts'], { markdownFiles: ['docs/a.md'] }),
    0,
  )
  const mdCall = state.spawnSyncCalls.find(
    call => call.command === MARKDOWNLINT_BIN,
  )
  assert.ok(mdCall?.args.includes('--fix'))
  assert.ok(mdCall?.args.includes('docs/a.md'))
})

test('module initialization includes --format unix in oxlint args when isAgent() is true', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-run-agent-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'agent-hooks.mjs')
  const driverPath = path.join(dir, 'driver.mts')
  const outPath = path.join(dir, 'calls.json')

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/env/agents.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isAgent() { return true }',
      }
    }
    if (url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function spawn() {
            throw new Error('unexpected spawn')
          }
          export function spawnSync(command, args = [], options = {}) {
            appendFileSync(${JSON.stringify(outPath)}, JSON.stringify({ command, args }) + '\\\\n')
            return { signal: null, status: 0, stderr: '', stdout: '' }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/lint/workflow-names.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function workflowNameDiagnostics() { return [] }',
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  writeFileSync(
    driverPath,
    `import { createLintRunners } from ${JSON.stringify(RUN_SCRIPT_URL)}
const runners = createLintRunners({
  fix: false,
  log() {},
  quiet: true,
  stdio: 'pipe',
  useShell: false,
})
process.exitCode = runners.runFiles(['src/a.ts'])
`,
  )

  const res = nodeSpawnSync(
    process.execPath,
    ['--import', hookPath, driverPath],
    {
      cwd: dir,
      encoding: 'utf8',
    },
  )
  assert.equal(res.status, 0, res.stderr)
  const calls = readFileSync(outPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { command: string; args: string[] })
  const oxlintCall = calls.find(call => call.command === OXLINT_BIN)
  assert.ok(oxlintCall)
  assert.ok(oxlintCall.args.includes('--format'))
  assert.ok(oxlintCall.args.includes('unix'))
})

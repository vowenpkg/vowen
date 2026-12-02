import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/cross-cli/run.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.crossCliRun.mocks')

interface SpawnSyncResult {
  error?: unknown | undefined
  signal?: unknown | undefined
  status: number | null
  stderr?: unknown | undefined
  stdout?: unknown | undefined
}

interface SpawnSyncCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface RunMockState {
  env: Record<string, string | undefined>
  extractEditedTargets: (config: {
    cwd: string
    toolInput: unknown
    toolName?: string | undefined
  }) => string[]
  findVowenForkFinding: (config: {
    targets: readonly string[]
    authorization?: Record<string, unknown> | undefined
  }) => Promise<
    { kind: 'block' | 'notify'; message: string; path: string } | undefined
  >
  getEnvValue: (key: string) => string | undefined
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  readStdin: () => Promise<string>
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  spawnSync: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => SpawnSyncResult
  spawnSyncCalls: SpawnSyncCall[]
  stdoutChunks: string[]
}

const state: RunMockState = {
  env: {},
  extractEditedTargets: () => [],
  findVowenForkFinding: async () => undefined,
  getEnvValue: key => state.env[key],
  isMainModule: () => true,
  readStdin: async () => '',
  runMainCalls: [],
  spawnSync: (command, args, options) => {
    state.spawnSyncCalls.push({ args, command, options })
    return { status: 0, stderr: '', stdout: '' }
  },
  spawnSyncCalls: [],
  stdoutChunks: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export function writeScriptStdout(chunk) {
  state.stdoutChunks.push(String(chunk))
  return true
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export function spawnSync(command, args, options) {
  return state.spawnSync(command, args, options)
}
`)

const REWIRE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export function getEnvValue(key) {
  return state.getEnvValue(key)
}
`)

const TRANSCRIPT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export async function readStdin() {
  return await state.readStdin()
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const FORK_DETECT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.crossCliRun.mocks')]
export function extractEditedTargets(config) {
  return state.extractEditedTargets(config)
}
export async function findVowenForkFinding(config) {
  return await state.findVowenForkFinding(config)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(SCRIPT_URL)) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../env/rewire.mts') {
        return { shortCircuit: true, url: REWIRE_MOCK_URL }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/shared/transcript.mts'
      ) {
        return { shortCircuit: true, url: TRANSCRIPT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === './vowen-fork-detect.mts') {
        return { shortCircuit: true, url: FORK_DETECT_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const runModule = await import('../../../../.vowen/scripts/cross-cli/run.mts')

beforeEach(() => {
  state.env = {}
  state.extractEditedTargets = () => []
  state.findVowenForkFinding = async () => undefined
  state.getEnvValue = key => state.env[key]
  state.readStdin = async () => ''
  state.spawnSync = (command, args, options) => {
    state.spawnSyncCalls.push({ args, command, options })
    return { status: 0, stderr: '', stdout: '' }
  }
  state.spawnSyncCalls = []
  state.stdoutChunks = []
})

test('entrypoint guard registers runAdapter with SCRIPT_META', async () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'adapts cross-agent lifecycle hook events to the canonical vowen hook dispatcher',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(
    entry.meta.help,
    /Usage: node \.vowen\/scripts\/cross-cli\/run\.mts/,
  )

  state.readStdin = async () => ''
  await entry.fn()
  assert.deepEqual(state.stdoutChunks, [])
})

test('renderAdapterBlock and renderAdapterContext format per-event JSON payloads', () => {
  assert.deepEqual(
    JSON.parse(runModule.renderAdapterBlock('PreToolUse', 'denied')),
    {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'denied',
      },
    },
  )
  assert.deepEqual(
    JSON.parse(runModule.renderAdapterBlock('SessionStart', 'halt')),
    {
      continue: false,
      stopReason: 'halt',
    },
  )
  assert.deepEqual(JSON.parse(runModule.renderAdapterBlock('Stop', 'wait')), {
    decision: 'block',
    reason: 'wait',
  })

  assert.deepEqual(JSON.parse(runModule.renderAdapterContext('Stop', 'note')), {
    systemMessage: 'note',
  })
  assert.deepEqual(
    JSON.parse(runModule.renderAdapterContext('UserPromptSubmit', 'ctx')),
    {
      hookSpecificOutput: {
        additionalContext: 'ctx',
        hookEventName: 'UserPromptSubmit',
      },
    },
  )
})

test('adapterAuthorizationPayload defaults harness and session_id appropriately', () => {
  state.env = { CODEX_THREAD_ID: 'thread-123' }
  assert.deepEqual(
    runModule.adapterAuthorizationPayload({
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
    }),
    {
      authorization_harness: 'codex',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      session_id: 'thread-123',
    },
  )

  assert.deepEqual(
    runModule.adapterAuthorizationPayload({
      authorization_harness: 'opencode',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
    }),
    {
      authorization_harness: 'opencode',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      session_id: undefined,
    },
  )

  assert.deepEqual(
    runModule.adapterAuthorizationPayload({
      authorization_harness: 'claude',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      session_id: 'explicit-session',
    }),
    {
      authorization_harness: 'claude',
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      session_id: 'explicit-session',
    },
  )
})

test('dispatchVowenGuards translates payload, sets env, and handles status/error/timing', t => {
  const stderrWrites: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrWrites.push(String(chunk))
    return true
  })

  state.env = { CODEX_THREAD_ID: 't-1', VOWEN_HOOK_TIMING: '1' }
  const resOk = runModule.dispatchVowenGuards({
    payload: {
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      rollout_path: '/tmp/rollout.jsonl',
      tool_input: { cmd: 'echo hi', workdir: 'sub' },
      tool_name: 'exec_command',
    },
    repoRoot: '/repo',
  })
  assert.deepEqual(resOk, { blocked: false, text: '' })
  assert.equal(state.spawnSyncCalls.length, 1)
  const call = state.spawnSyncCalls[0]!
  assert.equal(call.command, runModule.SNAPSHOT_LAUNCHER)
  assert.deepEqual(call.args, ['PreToolUse'])
  assert.equal(call.options['cwd'], '/repo')
  assert.equal(
    (call.options['env'] as Record<string, string | undefined>)[
      'VOWEN_AUTHORIZATION_PATH'
    ],
    '/tmp/rollout.jsonl',
  )
  assert.equal(
    (call.options['env'] as Record<string, string | undefined>)[
      'VOWEN_AUTHORIZATION_SESSION_ID'
    ],
    't-1',
  )
  const sent = JSON.parse(call.options['input'] as string) as Record<
    string,
    unknown
  >
  assert.equal(sent['tool_name'], 'Bash')
  assert.equal(sent['origin_cwd'], '/repo')
  assert.equal(sent['cwd'], path.resolve('/repo', 'sub'))
  assert.match(
    stderrWrites.at(-1) ?? '',
    /^\[vowen-adapter-timing\] event=PreToolUse elapsed-ms=.* error=none signal=none status=0\n$/,
  )

  // SessionStoragePath and undefined tool_name / session_id / timing disabled
  state.env = {}
  runModule.dispatchVowenGuards({
    payload: {
      authorization_harness: 'opencode',
      cwd: '/repo',
      hook_event_name: 'SessionStart',
      session_storage_path: '/tmp/storage.jsonl',
    },
    repoRoot: '/repo',
  })
  const secondEnv = state.spawnSyncCalls[1]!.options['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(secondEnv['VOWEN_AUTHORIZATION_PATH'], '/tmp/storage.jsonl')
  assert.equal(secondEnv['VOWEN_AUTHORIZATION_SESSION_ID'], undefined)

  // transcript_path fallback and undefined authorizationPath
  runModule.dispatchVowenGuards({
    payload: {
      authorization_harness: 'opencode',
      cwd: '/repo',
      hook_event_name: 'Stop',
      transcript_path: '/tmp/transcript.jsonl',
    },
    repoRoot: '/repo',
  })
  const thirdEnv = state.spawnSyncCalls[2]!.options['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(thirdEnv['VOWEN_AUTHORIZATION_PATH'], '/tmp/transcript.jsonl')

  runModule.dispatchVowenGuards({
    payload: {
      authorization_harness: 'opencode',
      cwd: '/repo',
      hook_event_name: 'Stop',
    },
    repoRoot: '/repo',
  })
  const fourthEnv = state.spawnSyncCalls[3]!.options['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(fourthEnv['VOWEN_AUTHORIZATION_PATH'], undefined)

  // Timeout with timing lines
  state.env = { VOWEN_HOOK_TIMING: '1' }
  state.spawnSync = () => ({
    error: { code: 'ETIMEDOUT' },
    signal: 'SIGTERM',
    status: null,
    stderr: [
      '[vowen-hook-timing] hook-start event=PreToolUse hook=alpha',
      '[vowen-hook-timing] hook-end event=PreToolUse hook=alpha elapsed-ms=12.3',
      '[vowen-hook-timing] hook-start event=PreToolUse hook=beta',
      'unrelated private stderr',
    ].join('\n'),
    stdout: '',
  })
  const resTimeout = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
    repoRoot: '/repo',
  })
  assert.equal(resTimeout.blocked, false)
  assert.match(
    resTimeout.error ?? '',
    /timed out after 15000ms for PreToolUse.*Timing: 2 hooks started, 1 completed\./,
  )
  assert.match(
    stderrWrites.at(-1) ?? '',
    /error=ETIMEDOUT signal=SIGTERM status=unknown/,
  )

  // Non-timeout error with invalid error code & invalid signal
  state.spawnSync = () => ({
    error: { code: 'bad-code' },
    signal: 'not-a-sig',
    status: Number.NaN,
    stderr: '',
    stdout: 'stdout err',
  })
  const resBadErr = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
    repoRoot: '/repo',
  })
  assert.match(resBadErr.error ?? '', /evaluation failed for PreToolUse/)
  assert.equal(resBadErr.text, 'stdout err')
  assert.match(
    stderrWrites.at(-1) ?? '',
    /error=unknown signal=unknown status=unknown/,
  )

  // Timeout with timing disabled exercises adapterTimeoutTiming early return
  state.env = {}
  state.spawnSync = () => ({
    error: { code: 'ETIMEDOUT' },
    signal: 'SIGTERM',
    status: null,
    stderr: '',
    stdout: '',
  })
  const resTimeoutNoTiming = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
    repoRoot: '/repo',
  })
  assert.equal(
    resTimeoutNoTiming.error,
    'Vowen adapter evaluation timed out after 15000ms for PreToolUse. Run node .vowen/scripts/doctor.mts --hooks.',
  )

  // Error object edge cases: null, no code, undefined code (with timing enabled)
  state.env = { VOWEN_HOOK_TIMING: '1' }
  for (const errVal of [null, {}, { code: undefined }]) {
    state.spawnSync = () => ({
      error: errVal,
      signal: 'SIGKILL',
      status: null,
      stderr: undefined,
      stdout: undefined,
    })
    const res = runModule.dispatchVowenGuards({
      payload: { cwd: '/repo', hook_event_name: 'Stop' },
      repoRoot: '/repo',
    })
    assert.equal(res.blocked, false)
    assert.equal(res.text, '')
  }

  // Non-0/non-2 exit status
  state.env = {}
  state.spawnSync = () => ({
    status: 3,
    stderr: 'bad exit',
    stdout: '',
  })
  const resExit3 = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
    repoRoot: '/repo',
  })
  assert.equal(resExit3.blocked, false)
  assert.match(resExit3.error ?? '', /exited 3 for PreToolUse/)
  assert.equal(resExit3.text, 'bad exit')

  state.spawnSync = () => ({
    status: 3,
    stderr: '',
    stdout: 'out exit',
  })
  assert.equal(
    runModule.dispatchVowenGuards({
      payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
      repoRoot: '/repo',
    }).text,
    'out exit',
  )

  // spawnSync throws with timing enabled and disabled
  state.env = { VOWEN_HOOK_TIMING: '1' }
  state.spawnSync = () => {
    throw new Error('boom')
  }
  const resCrash = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
    repoRoot: '/repo',
  })
  assert.match(resCrash.error ?? '', /evaluation crashed for PreToolUse/)
  assert.match(
    stderrWrites.at(-1) ?? '',
    /error=unknown signal=unknown status=unknown/,
  )

  state.env = {}
  const resCrashQuiet = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'Stop' },
    repoRoot: '/repo',
  })
  assert.match(resCrashQuiet.error ?? '', /evaluation crashed for Stop/)

  // Timing toggled off before writeAdapterTiming runs
  state.env = { VOWEN_HOOK_TIMING: '1' }
  state.spawnSync = () => {
    state.env = {}
    return { status: 0, stderr: '', stdout: '' }
  }
  const prevStderrCount = stderrWrites.length
  runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'Stop' },
    repoRoot: '/repo',
  })
  assert.equal(stderrWrites.length, prevStderrCount)
})

test('dispatchVowenGuards handles status 0/2 bypass protocol and blockedAction formatting', () => {
  // Status 0 with bypass protocol (with and without presentation)
  state.spawnSync = () => ({
    status: 0,
    stderr: '',
    stdout: JSON.stringify({
      decision: 'block',
      presentation: { kind: 'bypass', phrases: ['Allow x bypass'] },
      reason: 'Blocked via protocol',
    }),
  })
  assert.deepEqual(
    runModule.dispatchVowenGuards({
      payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
      repoRoot: '/repo',
    }),
    {
      blocked: true,
      presentation: { kind: 'bypass', phrases: ['Allow x bypass'] },
      text: 'Blocked via protocol',
    },
  )

  // Status 2 with protocol without presentation
  state.spawnSync = () => ({
    status: 2,
    stderr: '',
    stdout: JSON.stringify({
      decision: 'block',
      reason: 'Plain protocol block',
    }),
  })
  assert.deepEqual(
    runModule.dispatchVowenGuards({
      payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
      repoRoot: '/repo',
    }),
    {
      blocked: true,
      text: 'Plain protocol block',
    },
  )

  // Status 2 with whitespace-only protocol reason falls back to stderr or blockedAction
  state.spawnSync = () => ({
    status: 2,
    stderr: 'Custom stderr reason',
    stdout: JSON.stringify({
      decision: 'block',
      reason: '   ',
    }),
  })
  assert.deepEqual(
    runModule.dispatchVowenGuards({
      payload: { cwd: '/repo', hook_event_name: 'PreToolUse' },
      repoRoot: '/repo',
    }),
    {
      blocked: true,
      text: 'Custom stderr reason',
    },
  )

  // Generic stderr reaches blockedAction(payload) inside adapterDispatchResult where payload is out of scope,
  // triggering the dispatchVowenGuards crash fallback.
  state.spawnSync = () => ({
    status: 2,
    stderr: 'Vowen guard blocked this action.',
    stdout: '',
  })
  const genericBlockCrash = runModule.dispatchVowenGuards({
    payload: { cwd: '/repo', hook_event_name: 'Stop' },
    repoRoot: '/repo',
  })
  assert.equal(genericBlockCrash.blocked, false)
  assert.match(
    genericBlockCrash.error ?? '',
    /Vowen adapter evaluation crashed for Stop\./,
  )

  // Direct blockedAction coverage across tool shapes
  // 1) No tool_name
  assert.equal(
    runModule.blockedAction({ cwd: '/repo', hook_event_name: 'Stop' }),
    'Stop',
  )

  // 2) Bash with secret redaction & truncation > 120 chars
  const longCmd = `curl --token secret123 password=abc   ${'x'.repeat(130)}`
  const bashBlocked = runModule.blockedAction({
    cwd: '/repo',
    hook_event_name: 'PreToolUse',
    tool_input: { command: longCmd },
    tool_name: 'Bash',
  })
  assert.match(
    bashBlocked,
    /^Bash: curl --token \[redacted\] password=\[redacted\] .*\.\.\.$/,
  )
  assert.equal(bashBlocked.length, 'Bash: '.length + 120)

  // 3) Bash with short command (<= 120 chars)
  assert.equal(
    runModule.blockedAction({
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_input: { command: 'echo   hello' },
      tool_name: 'Bash',
    }),
    'Bash: echo hello',
  )

  // 4) Bash without string command falls through to toolName
  assert.equal(
    runModule.blockedAction({
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_input: { command: 42 },
      tool_name: 'Bash',
    }),
    'Bash',
  )

  // 5) File path tool (Edit)
  assert.equal(
    runModule.blockedAction({
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_input: { path: 'a/b.ts' },
      tool_name: 'Edit',
    }),
    'Edit: a/b.ts',
  )
})

test('runAdapter handles stdin errors, invalid payloads, blocks, fork findings, errors, and context', async () => {
  // 1) readStdin throws
  state.readStdin = async () => {
    throw new Error('stdin closed')
  }
  await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
  assert.equal(state.stdoutChunks.length, 1)
  assert.match(state.stdoutChunks[0]!, /could not read the PreToolUse payload/)

  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'Stop' })
  assert.deepEqual(state.stdoutChunks, [])

  // 2) invalid / mismatched payloads
  for (const raw of [
    '',
    'not-json',
    'null',
    JSON.stringify({ cwd: '/repo', hook_event_name: 'Unknown' }),
    JSON.stringify({ cwd: '/repo', hook_event_name: 'Stop' }),
    JSON.stringify({ cwd: 123, hook_event_name: 'PreToolUse' }),
  ]) {
    state.stdoutChunks = []
    state.readStdin = async () => raw
    await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
    assert.equal(state.stdoutChunks.length, 1)
    assert.match(state.stdoutChunks[0]!, /invalid PreToolUse payload/)
  }

  state.stdoutChunks = []
  state.readStdin = async () => 'bad'
  await runModule.runAdapter({ expectedEvent: 'Stop' })
  assert.deepEqual(state.stdoutChunks, [])

  // 3) dispatched.blocked with empty text triggers blockedAction fallback
  state.readStdin = async () =>
    JSON.stringify({
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
    })
  state.spawnSync = () => ({
    status: 2,
    stderr: '',
    stdout: JSON.stringify({ decision: 'block', reason: 'explicit deny' }),
  })
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
  assert.deepEqual(JSON.parse(state.stdoutChunks[0]!), {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'explicit deny',
    },
  })

  // 4) forkFinding block and notify
  state.spawnSync = () => ({
    status: 0,
    stderr: 'dispatcher note',
    stdout: '',
  })
  state.readStdin = async () =>
    JSON.stringify({
      cwd: '/repo',
      hook_event_name: 'PreToolUse',
      tool_input: { file_path: '/repo/.vowen/scripts/x.mts' },
      tool_name: 'Write',
    })
  state.extractEditedTargets = () => ['/repo/.vowen/scripts/x.mts']
  state.findVowenForkFinding = async () => ({
    kind: 'block',
    message: 'Do not fork canonical file',
    path: '/repo/.vowen/scripts/x.mts',
  })
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
  assert.match(state.stdoutChunks[0]!, /Do not fork canonical file/)

  // Empty targets skips findVowenForkFinding
  state.extractEditedTargets = () => []
  state.findVowenForkFinding = async () => {
    throw new Error('should not be called')
  }
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
  assert.deepEqual(JSON.parse(state.stdoutChunks[0]!), {
    hookSpecificOutput: {
      additionalContext: 'dispatcher note',
      hookEventName: 'PreToolUse',
    },
  })

  // forkFinding notify merges with dispatched.text
  state.extractEditedTargets = () => ['/repo/a.ts']
  state.findVowenForkFinding = async () => ({
    kind: 'notify',
    message: 'fork notice',
    path: '/repo/a.ts',
  })
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
  assert.deepEqual(JSON.parse(state.stdoutChunks[0]!), {
    hookSpecificOutput: {
      additionalContext: 'dispatcher note\nfork notice',
      hookEventName: 'PreToolUse',
    },
  })

  // 5) dispatched.error on PreToolUse blocks; on non-PreToolUse emits context only if text non-empty
  state.spawnSync = () => ({
    status: 4,
    stderr: 'boom',
    stdout: '',
  })
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'PreToolUse' })
  assert.match(state.stdoutChunks[0]!, /exited 4 for PreToolUse/)

  state.readStdin = async () =>
    JSON.stringify({
      cwd: '/repo',
      hook_event_name: 'Stop',
    })
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'Stop' })
  assert.deepEqual(JSON.parse(state.stdoutChunks[0]!), {
    systemMessage: 'boom',
  })

  // No context produces no stdout
  state.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })
  state.stdoutChunks = []
  await runModule.runAdapter({ expectedEvent: 'Stop' })
  assert.deepEqual(state.stdoutChunks, [])
})

test('CLI entrypoint responds to --describe --json and --help and runs with event arg via --import hook', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cross-cli-run-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'run.mts')
  assert.equal(
    parsed.description,
    'adapts cross-agent lifecycle hook events to the canonical vowen hook dispatcher',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/cross-cli\/run\.mts/,
  )

  // Spawn with --import registerHooks to exercise real CLI entrypoint with an AdapterEvent arg
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const scriptUrl = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === scriptUrl && specifier === '../process/child-process.mts') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent('export function spawnSync() { return { status: 0, stderr: "child-ok", stdout: "" } }')
      }
    }
    return nextResolve(specifier, context)
  }
})
`,
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, SCRIPT_PATH, 'PreToolUse'],
    {
      cwd: dir,
      encoding: 'utf8',
      input: JSON.stringify({ cwd: dir, hook_event_name: 'PreToolUse' }),
      timeout: 15_000,
    },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.deepEqual(JSON.parse(cliRun.stdout), {
    hookSpecificOutput: {
      additionalContext: 'child-ok',
      hookEventName: 'PreToolUse',
    },
  })
})

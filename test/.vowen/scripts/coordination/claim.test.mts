import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { claimStoreRoot } from '../../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
import { observeCoordinationSession } from '../../../../.vowen/scripts/coordination/mailbox.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/coordination/claim.mts', import.meta.url),
)

const rawTempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-cli-'))
const realTempRoot = realpathSync(rawTempRoot)
const repoRoot = path.join(realTempRoot, 'repo')
mkdirSync(repoRoot, { recursive: true })

setPath('socket-user-dir', realTempRoot)
clearPath('socket-tool-cache-dir')

interface LogEntry {
  readonly level: 'error' | 'log'
  readonly message: string
}

interface ClaimCliMockState {
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.claimCliMocks')
const mockState: ClaimCliMockState = {
  logs: [],
  repoRoot,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:claim-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claimCliMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:claim-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:claim-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claimCliMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:claim-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.claimCliMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? state.scriptArgs
            return argv.filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'log', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'error', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'error', message }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/coordination/claim.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:claim-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:claim-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:claim-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:claim-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { claimContext, main, resolveExplicitClaimSession } =
  await import('../../../../.vowen/scripts/coordination/claim.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  clearPath('socket-user-dir')
  clearPath('socket-tool-cache-dir')
  rmSync(rawTempRoot, { recursive: true, force: true })
})

function resetState(args: string[] = []): void {
  mockState.logs = []
  mockState.scriptArgs = args
  rmSync(path.join(repoRoot, '.cache'), { recursive: true, force: true })
  rmSync(path.join(realTempRoot, '_vowen'), { recursive: true, force: true })
}

const CLEAN_SESSION_ENV = {
  CLAUDE_CODE_SESSION_ID: undefined,
  CODEX_SESSION_ID: undefined,
  CODEX_THREAD_ID: undefined,
  OPENCODE_SESSION_ID: undefined,
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async () => {
  resetState([])
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /claim, release, hand off/)
  assert.match(
    entry.meta.help,
    /Usage: node \.vowen\/scripts\/coordination\/claim\.mts/,
  )

  const exitCode = await withEnvSync(CLEAN_SESSION_ENV, () => entry.fn())
  assert.equal(exitCode, 0)
  assert.equal(mockState.logs[0]?.message, 'Nobody holds a claim right now.')
})

test('claimContext and resolveExplicitClaimSession resolve explicit and missing identities', () => {
  resetState()
  withEnvSync(CLEAN_SESSION_ENV, () => {
    const missing = claimContext()
    assert.deepEqual(missing, {
      actorId: undefined,
      harness: undefined,
      label: undefined,
      projectDir: repoRoot,
    })

    const explicit = claimContext({ harness: 'codex', sessionId: 'sess-1' })
    assert.equal(explicit.harness, 'codex')
    assert.equal(explicit.label, 'codex session')
    assert.equal(explicit.projectDir, repoRoot)
    assert.match(explicit.actorId ?? '', /^[0-9a-f]{16}$/)
  })

  assert.deepEqual(resolveExplicitClaimSession(['src/a.ts']), {})
  assert.deepEqual(
    resolveExplicitClaimSession(['--harness', 'claude', '--session', 'abc']),
    { identity: { harness: 'claude', sessionId: 'abc' } },
  )
  const bad = resolveExplicitClaimSession([
    '--harness',
    'unknown',
    '--session',
    'abc',
  ])
  assert.ok('error' in bad)
  assert.match(bad.error, /Invalid explicit session identity/)
})

test('main validates explicit session, missing arguments, and unknown verbs', async () => {
  await withEnvSync(CLEAN_SESSION_ENV, async () => {
    resetState(['list', '--harness', 'invalid', '--session', 's1'])
    assert.equal(await main(), 2)
    assert.equal(mockState.logs[0]?.level, 'error')

    for (const verb of ['claim', 'release', 'handoff']) {
      resetState([verb, 'src/a.ts'])
      assert.equal(await main(), 2)
      assert.match(
        mockState.logs[0]?.message ?? '',
        /Cannot change path claims without a session identity\./,
      )
    }

    resetState(['handoff'])
    const missingHandoffTarget = await withEnvSync(
      { ...CLEAN_SESSION_ENV, CODEX_SESSION_ID: 's1' },
      () => main(),
    )
    assert.equal(missingHandoffTarget, 2)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /handoff needs a target actor/,
    )

    resetState(['who'])
    assert.equal(await main(), 2)
    assert.match(mockState.logs[0]?.message ?? '', /who needs a path/)

    resetState(['frobnicate'])
    assert.equal(await main(), 2)
    assert.match(mockState.logs[0]?.message ?? '', /unknown verb "frobnicate"/)
  })
})

test('main runs claim, who, list, handoff, and release flows', async () => {
  await withEnvSync(CLEAN_SESSION_ENV, async () => {
    const fileA = path.join(repoRoot, 'a.ts')
    const fileB = path.join(repoRoot, 'b.ts')
    resetState([
      'claim',
      fileA,
      fileB,
      '-v',
      '--harness',
      'codex',
      '--session',
      'sess-a',
      '--note',
      'working on it',
    ])
    assert.equal(await main(), 0)
    assert.match(mockState.logs[0]?.message ?? '', /Claimed 2 path\(s\)/)

    mockState.logs = []
    mockState.scriptArgs = [
      'claim',
      fileB,
      '--harness',
      'codex',
      '--session',
      'sess-a',
      '--note',
    ]
    assert.equal(await main(), 0)
    assert.match(mockState.logs[0]?.message ?? '', /Claimed 1 path\(s\)/)

    mockState.logs = []
    mockState.scriptArgs = [
      'who',
      fileA,
      '--harness',
      'codex',
      '--session',
      'sess-a',
    ]
    assert.equal(await main(), 0)
    assert.match(mockState.logs[0]?.message ?? '', /is yours: working on it/)

    mockState.logs = []
    mockState.scriptArgs = ['list']
    assert.equal(await main(), 0)
    assert.match(mockState.logs[0]?.message ?? '', /Current claims:/)

    const recipient = claimContext({ harness: 'claude', sessionId: 'sess-b' })
    mockState.logs = []
    mockState.scriptArgs = [
      'handoff',
      recipient.actorId!,
      fileA,
      '--harness',
      'codex',
      '--session',
      'sess-a',
    ]
    const failedHandoff = await main()
    assert.equal((failedHandoff as { exitCode: number }).exitCode, 1)

    observeCoordinationSession({
      actorId: recipient.actorId!,
      harness: 'claude',
      repoRoot,
    })
    mockState.logs = []
    mockState.scriptArgs = [
      'handoff',
      recipient.actorId!,
      fileA,
      '--harness',
      'codex',
      '--session',
      'sess-a',
      '--note',
      'over to you',
    ]
    const okHandoff = await main()
    assert.equal((okHandoff as { exitCode: number }).exitCode, 0)

    mockState.logs = []
    mockState.scriptArgs = [
      'release',
      fileB,
      '--harness',
      'codex',
      '--session',
      'sess-a',
    ]
    assert.equal(await main(), 0)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /Released 1 path\(s\); you still hold 0\./,
    )
  })
})

test('main dispatches legacy claim recovery', async () => {
  await withEnvSync(CLEAN_SESSION_ENV, async () => {
    resetState()
    const fileA = path.join(repoRoot, 'a.ts')
    const storeRoot = claimStoreRoot(repoRoot)
    mkdirSync(storeRoot, { recursive: true })
    const legacyActor = 'fedcba9876543210'
    const now = Date.now()
    writeFileSync(
      path.join(storeRoot, `${legacyActor}.json`),
      JSON.stringify({
        actorId: legacyActor,
        updatedAt: now,
        claims: [{ at: now, note: 'legacy', path: fileA }],
      }),
      'utf8',
    )
    mockState.scriptArgs = [
      'adopt-legacy',
      legacyActor,
      'a.ts',
      '--proof',
      'ticket-99',
      '--harness',
      'codex',
      '--session',
      'sess-a',
    ]
    const adoptResult = await main()
    assert.equal((adoptResult as { exitCode: number }).exitCode, 0)
    assert.match(mockState.logs[0]?.message ?? '', /"applied":false/)
  })
})

test('CLI child process executes --describe --json in an isolated repo via registerHooks', t => {
  const childDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-spawn-'))
  t.after(() => rmSync(childDir, { recursive: true, force: true }))
  const preload = path.join(childDir, 'preload.mjs')
  const pathsMock = path.join(childDir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(childDir)}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/coordination/claim.mts') && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )
  const result = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--describe', '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, VOWEN_HOME: path.join(childDir, 'vowen-home') },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(result.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'claim.mts')
  assert.match(manifest.description, /claim, release, hand off/)
})

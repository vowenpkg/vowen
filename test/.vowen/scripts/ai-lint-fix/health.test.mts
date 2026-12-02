import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { NoOpSpawnReceipt } from '../../../../.vowen/scripts/ai-lint-fix/health.mts'

interface HealthMockState {
  discovered: Record<string, string>
  runCommandQuietCalls: Array<{ command: string; options: unknown }>
  runCommandQuietHandler: (
    command: string,
    options: unknown,
  ) => Promise<{ exitCode: number; stderr: string; stdout: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.aiLintFix.healthMocks')
const mockState: HealthMockState = {
  discovered: {},
  runCommandQuietCalls: [],
  runCommandQuietHandler: async () => ({
    exitCode: 0,
    stderr: '',
    stdout: '1.0.0\n',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:health-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.healthMocks')]
          export function discoverAiAgents() {
            return state.discovered
          }
        `,
      }
    }
    if (url === 'mock:health-run-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.healthMocks')]
          export async function runCommandQuiet(command, options) {
            state.runCommandQuietCalls.push({ command, options })
            return state.runCommandQuietHandler(command, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ai-lint-fix/health.mts')) {
      if (specifier === './runtime.mts') {
        return { shortCircuit: true, url: 'mock:health-runtime' }
      }
      if (specifier === '../util/run-command.mts') {
        return { shortCircuit: true, url: 'mock:health-run-command' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildNoOpAbortMessage,
  classifyAiFailure,
  createNoOpTracker,
  evaluateCliProbe,
  FAILURE_REMEDY,
  fileDigest,
  NO_OP_ABORT_THRESHOLD,
  probeAiCli,
} = await import('../../../../.vowen/scripts/ai-lint-fix/health.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.discovered = {}
  mockState.runCommandQuietCalls = []
  mockState.runCommandQuietHandler = async () => ({
    exitCode: 0,
    stderr: '',
    stdout: '1.0.0\n',
  })
}

test('classifyAiFailure classifies environmental failure modes and ignores generic output', () => {
  assert.deepEqual(classifyAiFailure('', '   \n\t '), {
    kind: 'silent-exit',
    remedy: FAILURE_REMEDY['silent-exit'],
  })
  assert.deepEqual(classifyAiFailure('Missing native binary for arch', ''), {
    kind: 'launcher-broken',
    remedy: FAILURE_REMEDY['launcher-broken'],
  })
  assert.deepEqual(classifyAiFailure('', 'Please run claude install'), {
    kind: 'launcher-broken',
    remedy: FAILURE_REMEDY['launcher-broken'],
  })
  assert.deepEqual(
    classifyAiFailure('Do you trust the files in this folder?', ''),
    {
      kind: 'workspace-trust',
      remedy: FAILURE_REMEDY['workspace-trust'],
    },
  )
  assert.deepEqual(classifyAiFailure('', 'workspace-trust required'), {
    kind: 'workspace-trust',
    remedy: FAILURE_REMEDY['workspace-trust'],
  })
  assert.deepEqual(classifyAiFailure('', 'Rejected MultiEdit flag'), {
    kind: 'tool-policy',
    remedy: FAILURE_REMEDY['tool-policy'],
  })
  assert.deepEqual(classifyAiFailure('tool name not recognized: Foo', ''), {
    kind: 'tool-policy',
    remedy: FAILURE_REMEDY['tool-policy'],
  })
  assert.equal(
    classifyAiFailure('API request timed out', 'rate limit'),
    undefined,
  )
})

test('evaluateCliProbe interprets exit code and diagnostic fallback order', () => {
  assert.deepEqual(
    evaluateCliProbe({ exitCode: 0, stderr: '', stdout: '2.1.0\n' }),
    { ok: true },
  )
  assert.deepEqual(
    evaluateCliProbe({
      exitCode: 1,
      stderr: '  broken launcher\r\nmore',
      stdout: 'ignored',
    }),
    {
      detail: 'broken launcher',
      ok: false,
      reason: 'launcher-broken',
    },
  )
  assert.deepEqual(
    evaluateCliProbe({
      exitCode: 2,
      stderr: '   \n',
      stdout: '  stdout fallback\nsecond line',
    }),
    {
      detail: 'stdout fallback',
      ok: false,
      reason: 'launcher-broken',
    },
  )
  assert.deepEqual(
    evaluateCliProbe({ exitCode: 127, stderr: '', stdout: '   ' }),
    {
      detail: 'exit 127',
      ok: false,
      reason: 'launcher-broken',
    },
  )
})

test('createNoOpTracker tracks streaks and resets on real edits', () => {
  assert.equal(NO_OP_ABORT_THRESHOLD, 2)
  const tracker = createNoOpTracker()
  assert.deepEqual(tracker.receipts(), [])

  const receiptA: NoOpSpawnReceipt = {
    argv: ['claude', '--print'],
    exitCode: 0,
    file: 'a.ts',
    findings: 2,
    stderr: '',
    stdout: 'done',
  }
  const receiptB: NoOpSpawnReceipt = {
    argv: ['claude', '--print'],
    exitCode: 0,
    file: 'b.ts',
    findings: 1,
    stderr: 'blocked',
    stdout: '',
  }

  assert.equal(tracker.recordNoOp(receiptA), 1)
  assert.equal(tracker.recordNoOp(receiptB), 2)
  assert.deepEqual(tracker.receipts(), [receiptA, receiptB])

  tracker.recordEdit()
  assert.deepEqual(tracker.receipts(), [])
  assert.equal(tracker.recordNoOp(receiptA), 1)
  assert.deepEqual(tracker.receipts(), [receiptA])
})

test('buildNoOpAbortMessage formats receipts, truncates long output, and omits blank stderr', () => {
  const longOut = 'x'.repeat(700)
  const longErr = 'y'.repeat(700)
  const message = buildNoOpAbortMessage(
    [
      {
        argv: ['claude', '--print', '--model', 'haiku'],
        exitCode: 0,
        file: 'src/one.ts',
        findings: 3,
        stderr: '   ',
        stdout: '   ',
      },
      {
        argv: ['claude', '--print', '--model', 'sonnet'],
        exitCode: 0,
        file: 'src/two.ts',
        findings: 1,
        stderr: `  ${longErr}  `,
        stdout: `  ${longOut}  `,
      },
    ],
    5,
  )

  assert.match(message, /AI-fix aborting: 2 consecutive no-op spawns\./)
  assert.match(
    message,
    /Where:\s+src\/one\.ts, src\/two\.ts \(5 files unattempted\)\./,
  )
  assert.ok(message.includes(FAILURE_REMEDY['no-op']))
  assert.match(message, /file: src\/one\.ts \(3 findings, exit 0\)/)
  assert.match(message, /argv: claude --print --model haiku/)
  assert.match(message, /stdout: \(empty\)/)
  assert.match(message, new RegExp(`stdout: ${'x'.repeat(600)}(?!x)`))
  assert.match(message, new RegExp(`stderr: ${'y'.repeat(600)}(?!y)`))
  assert.equal(message.split('stderr:').length, 2)
})

test('fileDigest returns sha256 hex for readable files and undefined when missing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'health-digest-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const filePath = path.join(dir, 'sample.txt')
  writeFileSync(filePath, 'alpha\n', 'utf8')
  const digest1 = fileDigest(filePath)
  assert.ok(typeof digest1 === 'string' && /^[0-9a-f]{64}$/.test(digest1))

  writeFileSync(filePath, 'beta\n', 'utf8')
  const digest2 = fileDigest(filePath)
  assert.notEqual(digest2, digest1)

  assert.equal(fileDigest(path.join(dir, 'does-not-exist.txt')), undefined)
})

test('probeAiCli handles no agents, immediate success, fallback success, and all broken', async () => {
  resetMocks()
  mockState.discovered = {}
  assert.deepEqual(await probeAiCli('/repo'), {
    ok: false,
    reason: 'not-on-path',
    tried: [],
  })
  assert.equal(mockState.runCommandQuietCalls.length, 0)

  resetMocks()
  mockState.discovered = {
    claude: '/usr/bin/claude',
    codex: '/usr/bin/codex',
  }
  assert.deepEqual(await probeAiCli('/repo'), {
    agent: 'claude',
    bin: '/usr/bin/claude',
    ok: true,
    tried: ['claude', 'codex'],
  })
  assert.deepEqual(mockState.runCommandQuietCalls, [
    {
      command: '/usr/bin/claude',
      options: { args: ['--version'], cwd: '/repo', timeout: 15_000 },
    },
  ])

  resetMocks()
  mockState.discovered = {
    claude: '/usr/bin/claude',
    codex: '/usr/bin/codex',
  }
  mockState.runCommandQuietHandler = async command =>
    command === '/usr/bin/claude'
      ? { exitCode: 1, stderr: 'native binary missing', stdout: '' }
      : { exitCode: 0, stderr: '', stdout: 'codex 1.0' }
  assert.deepEqual(await probeAiCli('/repo'), {
    agent: 'codex',
    bin: '/usr/bin/codex',
    ok: true,
    tried: ['claude', 'codex'],
  })
  assert.equal(mockState.runCommandQuietCalls.length, 2)

  resetMocks()
  mockState.discovered = {
    claude: '/usr/bin/claude',
    gemini: '/usr/bin/gemini',
  }
  mockState.runCommandQuietHandler = async command =>
    command === '/usr/bin/claude'
      ? { exitCode: 1, stderr: 'claude failed', stdout: '' }
      : { exitCode: 127, stderr: 'gemini failed', stdout: '' }
  assert.deepEqual(await probeAiCli('/repo'), {
    detail: 'gemini failed',
    ok: false,
    reason: 'launcher-broken',
    tried: ['claude', 'gemini'],
  })
})

import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { EvaluateJudgment } from '../../../../.vowen/scripts/ai/typed-judgment/service.mts'
import type { ProsePolicyReport } from '../../../../.vowen/scripts/prose/engine/index.mts'
import type { ProseCliIo } from '../../../../.vowen/scripts/prose/run.mts'
import type { ToneConfig } from '../../../../.vowen/scripts/prose/tone/types.mts'

interface RunMockState {
  errors: string[]
  isMainModule: boolean
  logs: string[]
  policyReportOverride: ProsePolicyReport | undefined
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  stdinText: string
  toneSettingsFile: string
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-prose-run-test-'))

const MOCK_KEY = Symbol.for('vowen.prose.run.test.mocks')
const mockState: RunMockState = {
  errors: [],
  isMainModule: true,
  logs: [],
  policyReportOverride: undefined,
  runMainCalls: [],
  stdinText: '',
  toneSettingsFile: path.join(tempRoot, 'vowen-home', 'config', 'tone.json'),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const RUN_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/prose/run.mts', import.meta.url),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)
const LOGGER_URL = resolveUrl('../../../../.vowen/scripts/logger/default.mts')
const SETTINGS_URL = resolveUrl(
  '../../../../.vowen/scripts/prose/tone/settings.mts',
)
const ENGINE_URL = resolveUrl(
  '../../../../.vowen/scripts/prose/engine/index.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:prose-run-fs' }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:prose-run-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:prose-run-main' }
      }
      if (resolved.url === LOGGER_URL) {
        return { shortCircuit: true, url: 'mock:prose-run-logger' }
      }
      if (resolved.url === SETTINGS_URL) {
        return { shortCircuit: true, url: 'mock:prose-run-settings' }
      }
      if (resolved.url === ENGINE_URL) {
        return { shortCircuit: true, url: 'mock:prose-run-engine' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:prose-run-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { readFileSync as realReadFileSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.prose.run.test.mocks')]
          export function readFileSync(target, encoding) {
            if (target === 0) {
              return state.stdinText
            }
            return realReadFileSync(target, encoding)
          }
        `,
      }
    }
    if (url === 'mock:prose-run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.prose.run.test.mocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:prose-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isJsonRequested } from ${JSON.stringify(RUN_MAIN_URL)}
          const state = globalThis[Symbol.for('vowen.prose.run.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:prose-run-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.prose.run.test.mocks')]
          export function getDefaultLogger() {
            return {
              error(msg) { state.errors.push(msg) },
              log(msg) { state.logs.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:prose-run-settings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            readToneConfig as realReadToneConfig,
            writeDefaultToneConfig as realWriteDefaultToneConfig,
          } from ${JSON.stringify(SETTINGS_URL)}
          const state = globalThis[Symbol.for('vowen.prose.run.test.mocks')]
          export function toneSettingsPath() {
            return state.toneSettingsFile
          }
          export function readToneConfig(options) {
            return realReadToneConfig({ file: state.toneSettingsFile, ...options })
          }
          export function writeDefaultToneConfig(options) {
            return realWriteDefaultToneConfig({ file: state.toneSettingsFile, ...options })
          }
        `,
      }
    }
    if (url === 'mock:prose-run-engine') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            createProsePolicyReport as realCreateProsePolicyReport,
            evaluateProseReply,
            parseProseReplyEnvelope,
            serializeProseJson,
            serializeProsePolicyReport,
          } from ${JSON.stringify(ENGINE_URL)}
          const state = globalThis[Symbol.for('vowen.prose.run.test.mocks')]
          export {
            evaluateProseReply,
            parseProseReplyEnvelope,
            serializeProseJson,
            serializeProsePolicyReport,
          }
          export function createProsePolicyReport() {
            return state.policyReportOverride ?? realCreateProsePolicyReport()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const runMod = await import('../../../../.vowen/scripts/prose/run.mts')

test.after(() => {
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function createCaptureIo(options?: { json?: boolean; readInput?: string }): {
  io: ProseCliIo
  stderr: string[]
  stdout: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  const io: ProseCliIo = {
    json: options?.json ?? false,
    readInput: () => options?.readInput ?? '',
    stderr: text => stderr.push(text),
    stdout: text => stdout.push(text),
  }
  return { io, stderr, stdout }
}

function advisoryConfig(): ToneConfig {
  return {
    externalTransmissionAccepted: true,
    externalTransmissionScope: 'user',
    settingsVersion: '1',
    surfaces: {
      'agent-reply': 'advisory',
      documentation: 'advisory',
      'github-issue-body': 'advisory',
      'github-pr-body': 'advisory',
    },
  }
}

function offConfig(): ToneConfig {
  return {
    externalTransmissionAccepted: false,
    settingsVersion: '1',
    surfaces: {},
  }
}

const mockAdvisoryJudgment = (async () => ({
  answers: {
    clarity: {
      choice: 'clear',
      confidence: 0.9,
      probabilities: { ambiguous: 0.05, clear: 0.9, missing_context: 0.05 },
      type: 'choice',
    },
    constructiveness: {
      choice: 'actionable',
      confidence: 0.85,
      probabilities: {
        actionable: 0.85,
        dismissive: 0.05,
        informational: 0.05,
        insufficient_context: 0.05,
      },
      type: 'choice',
    },
    literalness: {
      choice: 'literal',
      confidence: 0.92,
      probabilities: {
        figurative: 0.03,
        insufficient_context: 0.02,
        literal: 0.92,
        sarcastic: 0.03,
      },
      type: 'choice',
    },
    tension: {
      choice: 'measured',
      confidence: 0.88,
      probabilities: {
        confrontational: 0.04,
        insufficient_context: 0.04,
        measured: 0.88,
        personally_hostile: 0.04,
      },
      type: 'choice',
    },
  } as never,
  ok: true,
  receipt: {
    costStatus: 'unavailable',
    model: 'test-model',
    usage: { inputTokens: 12, outputTokens: 6 },
    usageStatus: 'provider-reported',
  },
})) as unknown as EvaluateJudgment

test('top-level entrypoint registers main callback with runMain when isMainModule is true', async t => {
  assert.equal(mockState.runMainCalls.length, 1)
  const registered = mockState.runMainCalls[0]!
  assert.equal(registered.meta, runMod.SCRIPT_META)

  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
  mockState.logs = []
  mockState.errors = []
  process.argv = ['node', RUN_PATH, 'policy']
  const exitCode = await registered.fn()
  assert.equal(exitCode, runMod.PROSE_CLI_EXIT_CODES.passed)
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!, /Vowen writing policy/)
})

test('runProseCli check handles raw passing and failing prose in text and JSON modes', () => {
  const passText = createCaptureIo({
    json: false,
    readInput: 'Tests passed in `run.test.mts`.',
  })
  assert.equal(
    runMod.runProseCli(['check', '--profile', 'final'], passText.io),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.deepEqual(passText.stdout, [
    'Deterministic prose checks passed; full compliance was not assessed.\n',
  ])
  assert.deepEqual(passText.stderr, [])

  const passJson = createCaptureIo({
    json: true,
    readInput: 'Tests passed in `run.test.mts`.',
  })
  assert.equal(
    runMod.runProseCli(['check', '--profile', 'status'], passJson.io),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  const parsedPass = JSON.parse(passJson.stdout[0]!) as {
    stageStatus: string
  }
  assert.equal(parsedPass.stageStatus, 'not-checked')

  const failText = createCaptureIo({
    json: false,
    readInput: 'Everything looks great — nice work!',
  })
  assert.equal(
    runMod.runProseCli(['check', '--profile', 'final'], failText.io),
    runMod.PROSE_CLI_EXIT_CODES.failed,
  )
  assert.deepEqual(failText.stdout, ['Deterministic prose checks failed.\n'])

  const failJson = createCaptureIo({
    json: true,
    readInput: 'Everything looks great — nice work!',
  })
  assert.equal(
    runMod.runProseCli(['check', '--profile', 'final'], failJson.io),
    runMod.PROSE_CLI_EXIT_CODES.failed,
  )
  const parsedFail = JSON.parse(failJson.stdout[0]!) as {
    stageStatus: string
  }
  assert.equal(parsedFail.stageStatus, 'fail')
})

test('runProseCli check handles --envelope and rejects invalid check arguments', () => {
  const envelopeIo = createCaptureIo({
    json: true,
    readInput: JSON.stringify({
      content: 'Completed the update.',
      profile: 'final',
    }),
  })
  assert.equal(
    runMod.runProseCli(['check', '--envelope'], envelopeIo.io),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.equal(
    (JSON.parse(envelopeIo.stdout[0]!) as { stageStatus: string }).stageStatus,
    'not-checked',
  )

  const extraEnvelopeArg = createCaptureIo({
    json: false,
    readInput: JSON.stringify({
      content: 'Completed the update.',
      profile: 'final',
    }),
  })
  assert.equal(
    runMod.runProseCli(
      ['check', '--envelope', '--profile', 'final'],
      extraEnvelopeArg.io,
    ),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  assert.match(
    extraEnvelopeArg.stderr[0]!,
    /--envelope does not accept other check options/,
  )

  const wrongRawFlag = createCaptureIo({ json: false })
  assert.equal(
    runMod.runProseCli(['check', '--mode', 'final'], wrongRawFlag.io),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  assert.match(
    wrongRawFlag.stderr[0]!,
    /raw check input requires --profile <progress\|status\|final>/,
  )

  const missingProfileFlag = createCaptureIo({ json: false })
  assert.equal(
    runMod.runProseCli(['check'], missingProfileFlag.io),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  assert.match(
    missingProfileFlag.stderr[0]!,
    /raw check input requires --profile <progress\|status\|final>/,
  )

  const unknownProfile = createCaptureIo({ json: true })
  assert.equal(
    runMod.runProseCli(['check', '--profile', 'custom'], unknownProfile.io),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  const parsedError = JSON.parse(unknownProfile.stdout[0]!) as {
    error: string
    exitCode: number
    ok: boolean
  }
  assert.equal(parsedError.ok, false)
  assert.equal(parsedError.exitCode, runMod.PROSE_CLI_EXIT_CODES.invalid)
  assert.match(parsedError.error, /unknown reply profile "custom"/)
})

test('runProseCli policy handles text, JSON, findings failure, and invalid args', t => {
  t.after(() => {
    mockState.policyReportOverride = undefined
  })

  const textIo = createCaptureIo({ json: false })
  assert.equal(
    runMod.runProseCli(['policy'], textIo.io),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.match(textIo.stdout[0]!, /0 validation findings/)

  const jsonIo = createCaptureIo({ json: true })
  assert.equal(
    runMod.runProseCli(['policy'], jsonIo.io),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  const report = JSON.parse(jsonIo.stdout[0]!) as {
    findings: unknown[]
    policy: { rules: unknown[]; version: string }
  }
  assert.equal(report.findings.length, 0)
  assert.ok(report.policy.rules.length > 0)

  mockState.policyReportOverride = {
    findings: [{ code: 'test', message: 'broken', path: 'rules[0]' }],
    policy: report.policy as ProsePolicyReport['policy'],
  }
  const failPolicyIo = createCaptureIo({ json: false })
  assert.equal(
    runMod.runProseCli(['policy'], failPolicyIo.io),
    runMod.PROSE_CLI_EXIT_CODES.failed,
  )
  assert.match(failPolicyIo.stdout[0]!, /1 validation findings/)

  mockState.policyReportOverride = undefined
  const badPolicyIo = createCaptureIo({ json: false })
  assert.equal(
    runMod.runProseCli(['policy', '--extra'], badPolicyIo.io),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  assert.match(badPolicyIo.stderr[0]!, /policy does not accept command options/)
})

test('runProseCli rejects unknown and empty commands', () => {
  const unknownIo = createCaptureIo({ json: false })
  assert.equal(
    runMod.runProseCli(['bogus'], unknownIo.io),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  assert.match(unknownIo.stderr[0]!, /unknown command "bogus"/)

  const emptyIo = createCaptureIo({ json: true })
  assert.equal(
    runMod.runProseCli([], emptyIo.io),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  const parsed = JSON.parse(emptyIo.stdout[0]!) as { error: string }
  assert.match(parsed.error, /unknown command ""/)
})

test('runProseToneCli doctor reports provider readiness and initializes settings with --fix', async t => {
  const dir = mkdtempSync(path.join(tempRoot, 'doctor-'))
  const prevSettingsFile = mockState.toneSettingsFile
  mockState.toneSettingsFile = path.join(dir, 'config', 'tone.json')
  t.after(() => {
    mockState.toneSettingsFile = prevSettingsFile
  })

  const noVerifyIo = createCaptureIo({ json: false })
  assert.equal(
    await runMod.runProseToneCli(['tone', 'doctor'], noVerifyIo.io, {
      readFile: file => readFileSync(file, 'utf8'),
      toneConfig: offConfig(),
    }),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.match(noVerifyIo.stdout[0]!, /Tone doctor: unavailable; settings/)

  const failingVerifyIo = createCaptureIo({ json: true })
  assert.equal(
    await runMod.runProseToneCli(['tone', 'doctor'], failingVerifyIo.io, {
      readFile: file => readFileSync(file, 'utf8'),
      toneConfig: offConfig(),
      verifyProvider: async () => {
        throw new Error('offline')
      },
    }),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  const failingReport = JSON.parse(failingVerifyIo.stdout[0]!) as {
    providerReady: boolean
    status: string
  }
  assert.equal(failingReport.providerReady, false)
  assert.equal(failingReport.status, 'unavailable')

  const fixReadyIo = createCaptureIo({ json: true })
  assert.equal(
    await runMod.runProseToneCli(['tone', 'doctor', '--fix'], fixReadyIo.io, {
      readFile: file => readFileSync(file, 'utf8'),
      toneConfig: advisoryConfig(),
      verifyProvider: async () => {},
    }),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  const readyReport = JSON.parse(fixReadyIo.stdout[0]!) as {
    externalTransmissionAccepted: boolean
    providerReady: boolean
    settingsPath: string
    status: string
  }
  assert.equal(readyReport.providerReady, true)
  assert.equal(readyReport.status, 'ready')
  assert.equal(readyReport.externalTransmissionAccepted, true)
  assert.equal(readyReport.settingsPath, mockState.toneSettingsFile)
  assert.equal(
    JSON.parse(readFileSync(mockState.toneSettingsFile, 'utf8'))
      .externalTransmissionAccepted,
    false,
  )

  await assert.rejects(
    runMod.runProseToneCli(
      ['tone', 'doctor', '--bogus'],
      createCaptureIo().io,
      {
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: offConfig(),
      },
    ),
    /tone doctor accepts only --fix/,
  )
  await assert.rejects(
    runMod.runProseToneCli(
      ['tone', 'doctor', '--fix', '--fix'],
      createCaptureIo().io,
      {
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: offConfig(),
      },
    ),
    /tone doctor accepts only --fix/,
  )
})

test('runProseToneCli tui handles cancel, preview, send, and cancelled signal', async () => {
  const cancelIo = createCaptureIo({ json: false })
  assert.equal(
    await runMod.runProseToneCli(['tone', 'tui', '--cancel'], cancelIo.io, {
      readFile: file => readFileSync(file, 'utf8'),
      toneConfig: advisoryConfig(),
    }),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.match(cancelIo.stdout[0]!, /Tone action: preview/)
  assert.match(cancelIo.stdout[0]!, /Cancelled: yes/)

  const previewIo = createCaptureIo({ json: false })
  assert.equal(
    await runMod.runProseToneCli(
      ['tone', 'tui', '--surface', 'agent-reply'],
      previewIo.io,
      {
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: advisoryConfig(),
      },
    ),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.match(previewIo.stdout[0]!, /Tone action: preview/)
  assert.match(previewIo.stdout[0]!, /Cancelled: no/)

  const sendIo = createCaptureIo({
    json: false,
    readInput: 'Please update the configuration file.',
  })
  assert.equal(
    await runMod.runProseToneCli(
      ['tone', 'tui', '--send', '--surface', 'agent-reply'],
      sendIo.io,
      {
        evaluateJudgment: mockAdvisoryJudgment,
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: advisoryConfig(),
      },
    ),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.match(sendIo.stdout[0]!, /Tone action: sent/)
  assert.match(sendIo.stdout[0]!, /Cancelled: no/)
  assert.match(sendIo.stdout[0]!, /Tone analysis: advisory/)

  const controller = new AbortController()
  controller.abort()
  const abortedIo = createCaptureIo({
    json: false,
    readInput: 'Please update the configuration file.',
  })
  assert.equal(
    await runMod.runProseToneCli(
      ['tone', 'tui', '--send', '--surface', 'agent-reply'],
      abortedIo.io,
      {
        evaluateJudgment: mockAdvisoryJudgment,
        readFile: file => readFileSync(file, 'utf8'),
        signal: controller.signal,
        toneConfig: advisoryConfig(),
      },
    ),
    runMod.PROSE_CLI_EXIT_CODES.incompleteAudit,
  )
  assert.match(abortedIo.stdout[0]!, /Cancelled: yes/)
  assert.match(abortedIo.stdout[0]!, /Tone analysis: unavailable \(cancelled\)/)
})

test('runProseToneCli evaluates prose in JSON and summary modes and validates options', async t => {
  const dir = mkdtempSync(path.join(tempRoot, 'tone-file-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sampleFile = path.join(dir, 'sample.md')
  writeFileSync(sampleFile, 'Please review the updated documentation.\n')

  const jsonIo = createCaptureIo({
    json: true,
    readInput: 'The build passed with zero warnings.',
  })
  assert.equal(
    await runMod.runProseToneCli(
      ['tone', '--surface', 'documentation', '--profile', 'status'],
      jsonIo.io,
      {
        evaluateJudgment: mockAdvisoryJudgment,
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: advisoryConfig(),
      },
    ),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  const receipt = JSON.parse(jsonIo.stdout[0]!) as {
    reason: string
    status: string
    surface: string
  }
  assert.equal(receipt.status, 'advisory')
  assert.equal(receipt.surface, 'documentation')

  const fileSummaryIo = createCaptureIo({ json: false })
  assert.equal(
    await runMod.runProseToneCli(
      ['tone', '--surface', 'github-pr-body', '--file', sampleFile],
      fileSummaryIo.io,
      {
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: offConfig(),
      },
    ),
    runMod.PROSE_CLI_EXIT_CODES.incompleteAudit,
  )
  assert.match(
    fileSummaryIo.stdout[0]!,
    /Tone analysis: skipped \(not-opted-in\)/,
  )

  const invalidCases: Array<[string[], RegExp]> = [
    [
      ['tone', '--surface', 'agent-reply', '--surface', 'documentation'],
      /tone option --surface requires one value and cannot repeat/,
    ],
    [
      ['tone', '--file'],
      /tone option --file requires one value and cannot repeat/,
    ],
    [
      ['tone', '--file', '--surface', 'agent-reply'],
      /tone option --file requires one value and cannot repeat/,
    ],
    [
      ['tone', 'tui', '--cancel', '--cancel'],
      /tone option --cancel cannot repeat/,
    ],
    [
      ['tone', 'tui', '--send', '--cancel'],
      /tone tui accepts either --cancel or --send/,
    ],
    [['tone', '--unknown'], /unsupported tone option "--unknown"/],
    [
      ['tone', '--profile', 'bad', '--surface', 'agent-reply'],
      /tone profile must be progress, status, or final/,
    ],
    [['tone'], /tone requires --surface <supported-surface>/],
    [
      ['tone', '--surface', 'bad-surface'],
      /tone requires --surface <supported-surface>/,
    ],
  ]

  for (const [args, pattern] of invalidCases) {
    await assert.rejects(
      runMod.runProseToneCli(args, createCaptureIo().io, {
        readFile: file => readFileSync(file, 'utf8'),
        toneConfig: offConfig(),
      }),
      pattern,
    )
  }
})

test('main integrates stdin, file reads, process.argv fallback, and logger output', async t => {
  const dir = mkdtempSync(path.join(tempRoot, 'main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sampleFile = path.join(dir, 'note.md')
  writeFileSync(sampleFile, 'Check completed without warnings.\n')

  const prevArgv = process.argv
  const prevSettingsFile = mockState.toneSettingsFile
  mockState.toneSettingsFile = path.join(dir, 'missing-tone.json')
  t.after(() => {
    process.argv = prevArgv
    mockState.toneSettingsFile = prevSettingsFile
  })

  mockState.logs = []
  mockState.errors = []
  mockState.stdinText = 'Tests passed in `run.test.mts`.'
  assert.equal(
    await runMod.main({ argv: ['check', '--profile', 'final'], json: false }),
    runMod.PROSE_CLI_EXIT_CODES.passed,
  )
  assert.deepEqual(mockState.logs, [
    'Deterministic prose checks passed; full compliance was not assessed.',
  ])

  mockState.logs = []
  mockState.errors = []
  assert.equal(
    await runMod.main({ argv: ['bogus'], json: false }),
    runMod.PROSE_CLI_EXIT_CODES.invalid,
  )
  assert.equal(mockState.errors.length, 1)
  assert.match(mockState.errors[0]!, /unknown command "bogus"/)

  mockState.logs = []
  assert.equal(
    await runMod.main({
      argv: ['tone', '--surface', 'github-issue-body', '--file', sampleFile],
      json: false,
    }),
    runMod.PROSE_CLI_EXIT_CODES.incompleteAudit,
  )
  assert.deepEqual(mockState.logs, ['Tone analysis: skipped (not-opted-in)'])

  mockState.logs = []
  process.argv = ['node', RUN_PATH, 'policy', '--json']
  assert.equal(await runMod.main(), runMod.PROSE_CLI_EXIT_CODES.passed)
  assert.equal(mockState.logs.length, 1)
  const policyOut = JSON.parse(mockState.logs[0]!) as { findings: unknown[] }
  assert.equal(policyOut.findings.length, 0)
})

test('CLI entrypoint responds to --describe --json and --help in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prose-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const env = { ...process.env, HOME: dir, VOWEN_HOME: dir }
  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', env, timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'checks agent replies against the active Vowen writing policy and reports policy coverage',
  )

  const helpRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', env, timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/prose\/run\.mts/)
})

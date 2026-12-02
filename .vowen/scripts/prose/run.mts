#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import process from 'node:process'

import { errorMessage } from '../errors/message.mts'
import { getDefaultLogger } from '../logger/default.mts'

import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'
import { parseProseReplyEnvelope } from './engine/envelope.mts'
import { evaluateProseReply } from './engine/evaluate.mts'
import { serializeProseJson } from './engine/json.mts'
import {
  createProsePolicyReport,
  serializeProsePolicyReport,
} from './engine/policy-report.mts'
import { AGENT_REPLY_WORD_LIMITS } from './profiles.mts'
import { verifyTypeSafeLocalModels } from '../ai/balancer/typesafe/client.mts'
import { evaluateJudgment } from '../ai/typed-judgment/client.mts'
import { evaluateTone } from './tone/evaluate.mts'
import {
  readToneConfig,
  toneSettingsPath,
  writeDefaultToneConfig,
} from './tone/settings.mts'
import { renderToneSummary, renderToneTui } from './tone/tui.mts'

import type { AgentReplyProfile } from './profiles.mts'
import type { EvaluateJudgment } from '../ai/typed-judgment/service.mts'
import type { ToneSurface } from './tone/types.mts'
import type { ProseReplyCheckInput } from './engine/evaluate.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

export interface ProseCliIo {
  readonly json: boolean
  readonly readInput: () => string
  readonly stderr: (text: string) => void
  readonly stdout: (text: string) => void
}

export const PROSE_CLI_EXIT_CODES = Object.freeze({
  failed: 1,
  incompleteAudit: 2,
  invalid: 3,
  passed: 0,
} as const)

export type ProseCliExitCode =
  (typeof PROSE_CLI_EXIT_CODES)[keyof typeof PROSE_CLI_EXIT_CODES]

export interface ProseMainOptions {
  argv?: readonly string[] | undefined
  evaluateJudgment?: EvaluateJudgment | undefined
  json?: boolean | undefined
  readFile?: ((file: string) => string) | undefined
  signal?: AbortSignal | undefined
  toneConfig?: ReturnType<typeof readToneConfig> | undefined
  verifyProvider?: (() => Promise<void>) | undefined
}

export interface ProseToneDependencies {
  readonly evaluateJudgment?: EvaluateJudgment | undefined
  readonly readFile: (file: string) => string
  readonly signal?: AbortSignal | undefined
  readonly toneConfig: ReturnType<typeof readToneConfig>
  readonly verifyProvider?: (() => Promise<void>) | undefined
}

function proseCliError(detail: string): string {
  return `Invalid prose command. Where: command input. Saw: ${detail}. Wanted: a supported command and valid input. Fix: run with --help.`
}

function isAgentReplyProfile(value: string): value is AgentReplyProfile {
  return Object.hasOwn(AGENT_REPLY_WORD_LIMITS, value)
}

function parseRawCheckInput(
  args: readonly string[],
  content: string,
): ProseReplyCheckInput {
  if (args.length !== 2 || args[0] !== '--profile') {
    throw new Error(
      'raw check input requires --profile <progress|status|final>',
    )
  }
  const profile = args[1]!
  if (!isAgentReplyProfile(profile)) {
    throw new Error(`unknown reply profile ${JSON.stringify(profile)}`)
  }
  return { content, profile }
}

function checkSummary(serializedReceipt: string): string {
  const receipt = JSON.parse(serializedReceipt) as {
    readonly stageStatus: string
  }
  return receipt.stageStatus === 'fail'
    ? 'Deterministic prose checks failed.\n'
    : 'Deterministic prose checks passed; full compliance was not assessed.\n'
}

export function runProseCli(
  argv: readonly string[],
  io: ProseCliIo,
): ProseCliExitCode {
  const command = argv[0]
  try {
    if (command === 'check') {
      const args = argv.slice(1)
      const envelope = args[0] === '--envelope'
      const checkInput = envelope
        ? parseProseReplyEnvelope(io.readInput())
        : parseRawCheckInput(args, io.readInput())
      if (envelope && args.length !== 1) {
        throw new Error('--envelope does not accept other check options')
      }
      const result = evaluateProseReply(checkInput)
      io.stdout(
        io.json
          ? result.serializedReceipt
          : checkSummary(result.serializedReceipt),
      )
      return result.exitCode
    }
    if (command === 'policy') {
      if (argv.length !== 1) {
        throw new Error('policy does not accept command options')
      }
      const report = createProsePolicyReport()
      if (io.json) {
        io.stdout(serializeProsePolicyReport(report))
      } else {
        io.stdout(
          `Vowen writing policy ${report.policy.version}: ${report.policy.rules.length} rules, ${report.findings.length} validation findings.\n`,
        )
      }
      return report.findings.length === 0
        ? PROSE_CLI_EXIT_CODES.passed
        : PROSE_CLI_EXIT_CODES.failed
    }
    throw new Error(`unknown command ${JSON.stringify(command ?? '')}`)
  } catch (error) {
    const detail = errorMessage(error)
    const message = proseCliError(detail)
    if (io.json) {
      io.stdout(
        `${serializeProseJson({ error: message, exitCode: PROSE_CLI_EXIT_CODES.invalid, ok: false })}\n`,
      )
    } else {
      io.stderr(`${message}\n`)
    }
    return PROSE_CLI_EXIT_CODES.invalid
  }
}

export async function runProseToneCli(
  argv: readonly string[],
  io: ProseCliIo,
  dependencies: ProseToneDependencies,
): Promise<ProseCliExitCode> {
  const args = argv.slice(1)
  if (args[0] === 'doctor') {
    if (
      args.some((arg, index) => index > 0 && arg !== '--fix') ||
      args.filter(arg => arg === '--fix').length > 1
    ) {
      throw new Error('tone doctor accepts only --fix')
    }
    const fix = args.includes('--fix')
    if (fix) {
      writeDefaultToneConfig()
    }
    const providerReady = await proseToneProviderReady(
      dependencies.verifyProvider,
    )
    const report = {
      externalTransmissionAccepted:
        dependencies.toneConfig.externalTransmissionAccepted,
      providerReady,
      settingsPath: toneSettingsPath(),
      status: providerReady ? 'ready' : 'unavailable',
    }
    io.stdout(
      io.json
        ? `${serializeProseJson(report)}\n`
        : `Tone doctor: ${report.status}; settings ${report.settingsPath}.\n`,
    )
    return PROSE_CLI_EXIT_CODES.passed
  }
  const tui = args[0] === 'tui'
  const actionArgs = tui ? args.slice(1) : args
  validateToneActionArgs(actionArgs, { tui })
  if (tui && actionArgs.includes('--cancel')) {
    io.stdout(
      `${renderToneTui({ action: 'preview', cancelled: true, estimatedCost: 'unknown', requestCount: 0 })}\n`,
    )
    return PROSE_CLI_EXIT_CODES.passed
  }
  if (tui && !actionArgs.includes('--send')) {
    io.stdout(
      `${renderToneTui({ action: 'preview', cancelled: false, estimatedCost: 'unknown', requestCount: 0 })}\n`,
    )
    return PROSE_CLI_EXIT_CODES.passed
  }
  const surface = toneSurfaceOption(actionArgs)
  const source = toneInput(actionArgs, io, dependencies)
  const evaluated = await evaluateTone(
    source,
    surface,
    dependencies.toneConfig,
    {
      evaluateJudgment: dependencies.evaluateJudgment,
      signal: dependencies.signal,
    },
  )
  if (io.json) {
    io.stdout(`${serializeProseJson(evaluated.receipt)}\n`)
  } else if (tui) {
    io.stdout(
      `${renderToneTui({ action: 'sent', cancelled: evaluated.receipt.reason === 'cancelled', estimatedCost: 'unknown', receipt: evaluated.receipt, requestCount: evaluated.receipt.requestCount })}\n`,
    )
  } else {
    io.stdout(`${renderToneSummary(evaluated.receipt)}\n`)
  }
  return evaluated.receipt.status === 'advisory'
    ? PROSE_CLI_EXIT_CODES.passed
    : PROSE_CLI_EXIT_CODES.incompleteAudit
}

async function proseToneProviderReady(
  verify: (() => Promise<void>) | undefined,
): Promise<boolean> {
  if (verify === undefined) {
    return false
  }
  try {
    await verify()
    return true
  } catch {
    return false
  }
}

function validateToneActionArgs(
  args: readonly string[],
  options?: { readonly tui?: boolean | undefined } | undefined,
): void {
  const config = { __proto__: null, ...options }
  const seen = new Set<string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (['--file', '--profile', '--surface'].includes(arg)) {
      if (
        seen.has(arg) ||
        args[index + 1] === undefined ||
        args[index + 1]!.startsWith('--')
      ) {
        throw new Error(
          `tone option ${arg} requires one value and cannot repeat`,
        )
      }
      seen.add(arg)
      index += 1
      continue
    }
    if (config.tui && (arg === '--cancel' || arg === '--send')) {
      if (seen.has(arg)) {
        throw new Error(`tone option ${arg} cannot repeat`)
      }
      seen.add(arg)
      continue
    }
    throw new Error(`unsupported tone option ${JSON.stringify(arg)}`)
  }
  if (seen.has('--cancel') && seen.has('--send')) {
    throw new Error('tone tui accepts either --cancel or --send')
  }
  const profileIndex = args.indexOf('--profile')
  if (
    profileIndex !== -1 &&
    !isAgentReplyProfile(args[profileIndex + 1] ?? '')
  ) {
    throw new Error('tone profile must be progress, status, or final')
  }
}

function toneSurfaceOption(args: readonly string[]): ToneSurface {
  const index = args.indexOf('--surface')
  const value = args[index + 1]
  if (
    ![
      'agent-reply',
      'documentation',
      'github-issue-body',
      'github-pr-body',
    ].includes(value ?? '')
  ) {
    throw new Error('tone requires --surface <supported-surface>')
  }
  return value as ToneSurface
}

function toneInput(
  args: readonly string[],
  io: ProseCliIo,
  dependencies: ProseToneDependencies,
): string {
  const index = args.indexOf('--file')
  return index === -1
    ? io.readInput()
    : dependencies.readFile(args[index + 1] ?? '')
}

export async function main(
  options: ProseMainOptions = {},
): Promise<ProseCliExitCode> {
  const argv = options.argv ?? getScriptArgs()
  const command = argv[0]
  const io: ProseCliIo = {
    json: options.json ?? isJsonRequested(process.argv.slice(2)),
    readInput: () =>
      command === 'check' || command === 'tone' ? readFileSync(0, 'utf8') : '',
    stderr: text => logger.error(text.trimEnd()),
    stdout: text => logger.log(text.trimEnd()),
  }
  return command === 'tone'
    ? runProseToneCli(argv, io, {
        evaluateJudgment: options.evaluateJudgment,
        readFile: options.readFile ?? (file => readFileSync(file, 'utf8')),
        signal: options.signal,
        toneConfig: options.toneConfig ?? readToneConfig(),
        verifyProvider: options.verifyProvider,
      })
    : runProseCli(argv, io)
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks agent replies against the active Vowen writing policy and reports policy coverage',
  help: `Usage: node .vowen/scripts/prose/run.mts <check|policy|tone> [options]

  check --profile <progress|status|final>  check plain text from stdin
  check --envelope                         check a JSON reply envelope from stdin
  policy                                  report the registered policy and validation state
  tone --surface <surface>                review selected prose from stdin
  tone --surface <surface> --file <path>  review selected prose from a file
  tone tui [--send] --surface <surface>   preview or explicitly send from the TUI
  tone doctor [--fix]                     report or initialize disabled user settings
  --json                                  emit stable machine-readable output

Exits: 0 stage passed; 1 evaluated requirement failed; 2 full audit incomplete;
3 invalid invocation, parse failure, internal error, or unavailable runtime.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(
    () =>
      main({
        evaluateJudgment,
        verifyProvider: verifyTypeSafeLocalModels,
      }),
    SCRIPT_META,
  )
}

#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { evaluateJudgment } from '../../typed-judgment/client.mts'
import { readTypeSafeLoopbackCapability } from '../loopback-auth.mts'
import { getVowenStateDbPath } from '../../../paths/runtime.mts'
import {
  getScriptArgs,
  getScriptLogger,
} from '../../../process/script-output.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../../process/main/run.mts'
import { orchestrateEvent } from './orchestration.mts'
import { EventStateStore } from './store.mts'
import type {
  EventJudgmentEvaluator,
  EventMode,
  EventOwner,
  EventPolicy,
  OrchestrationEvent,
} from './types.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'

const logger = getScriptLogger()
export const EVENT_COMMAND_POLICY = Object.freeze({
  confidenceThreshold: 0.7,
  marginThreshold: 0.2,
  maxQueueAgeMs: 30_000,
  maxSummaryCharacters: 256,
})
const EVENT_COMMAND_MODES = new Set<EventMode>(['off', 'shadow'])

export interface EventCommandDocument {
  readonly event: OrchestrationEvent
  readonly owners: readonly EventOwner[]
}

export interface EventCommandDependencies {
  readonly deliver?: (() => Promise<boolean>) | undefined
  readonly evaluator?: EventJudgmentEvaluator | undefined
  readonly readCapability?: (() => Promise<string | undefined>) | undefined
  readonly store?: EventStateStore | undefined
}

export interface EventDoctorOptions extends EventCommandDependencies {
  readonly fix?: boolean | undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function requiredString(
  value: unknown,
  field: string,
  maxLength = 256,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    /[\x00-\x1f\x7f]/u.test(value)
  ) {
    throw new Error(
      `Event input rejected. Where: ${field}. Saw: an invalid string. Wanted: one bounded non-control string. Fix: correct the event document.`,
    )
  }
  return value
}

function optionalString(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : requiredString(value, field)
}

function oneOf<const Value extends string>(
  value: unknown,
  allowed: readonly Value[],
  field: string,
): Value {
  if (typeof value === 'string' && allowed.includes(value as Value)) {
    return value as Value
  }
  throw new Error(
    `Event input rejected. Where: ${field}. Saw: ${String(value)}. Wanted: ${allowed.join(', ')}. Fix: correct the event document.`,
  )
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') {
    return value
  }
  throw new Error(
    `Event input rejected. Where: ${field}. Saw: a non-boolean value. Wanted: true, false, or omission. Fix: correct the event document.`,
  )
}

function optionalTimestamp(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined
  }
  if (Number.isSafeInteger(value) && Number(value) >= 0) {
    return Number(value)
  }
  throw new Error(
    `Event input rejected. Where: ${field}. Saw: an invalid timestamp. Wanted: a non-negative integer. Fix: correct the event document.`,
  )
}

function parseEvent(value: unknown): OrchestrationEvent {
  const input = record(value)
  if (input === undefined) {
    throw new Error(
      'Event input rejected. Where: event. Saw: a non-object value. Wanted: event metadata. Fix: correct the event document.',
    )
  }
  return {
    deadlineMs: optionalTimestamp(input['deadlineMs'], 'event.deadlineMs'),
    duplicateDigest: optionalString(
      input['duplicateDigest'],
      'event.duplicateDigest',
    ),
    duplicateVerified: optionalBoolean(
      input['duplicateVerified'],
      'event.duplicateVerified',
    ),
    explicitRecipient: optionalString(
      input['explicitRecipient'],
      'event.explicitRecipient',
    ),
    id: requiredString(input['id'], 'event.id'),
    intent:
      input['intent'] === undefined
        ? undefined
        : oneOf(
            input['intent'],
            [
              'approval',
              'cancel',
              'credential',
              'objective',
              'ordinary',
              'status',
            ],
            'event.intent',
          ),
    outcome:
      input['outcome'] === undefined
        ? undefined
        : oneOf(
            input['outcome'],
            ['failure', 'success', 'unknown'],
            'event.outcome',
          ),
    ownerActive:
      optionalBoolean(input['ownerActive'], 'event.ownerActive') ?? false,
    ownerId: optionalString(input['ownerId'], 'event.ownerId'),
    parentId: optionalString(input['parentId'], 'event.parentId'),
    publishResult: optionalBoolean(
      input['publishResult'],
      'event.publishResult',
    ),
    repository: requiredString(input['repository'], 'event.repository'),
    requiredGate: optionalBoolean(input['requiredGate'], 'event.requiredGate'),
    securityAlert: optionalBoolean(
      input['securityAlert'],
      'event.securityAlert',
    ),
    source: oneOf(
      input['source'],
      ['external', 'human', 'system'],
      'event.source',
    ),
    summary: requiredString(input['summary'], 'event.summary', 4096),
    taskId: optionalString(input['taskId'], 'event.taskId'),
    type: oneOf(
      input['type'],
      ['email', 'subagent', 'tool', 'user'],
      'event.type',
    ),
    urgency: oneOf(
      input['urgency'],
      ['high', 'low', 'normal'],
      'event.urgency',
    ),
  }
}

function parseOwner(value: unknown, index: number): EventOwner {
  const input = record(value)
  if (input === undefined) {
    throw new Error(
      `Event input rejected. Where: owners[${String(index)}]. Saw: a non-object value. Wanted: owner metadata. Fix: correct the event document.`,
    )
  }
  return {
    active: optionalBoolean(input['active'], 'owner.active') ?? false,
    id: requiredString(input['id'], 'owner.id'),
    repository: requiredString(input['repository'], 'owner.repository'),
    taskId: requiredString(input['taskId'], 'owner.taskId'),
    typedInbox:
      optionalBoolean(input['typedInbox'], 'owner.typedInbox') ?? false,
  }
}

export function parseEventCommandDocument(text: string): EventCommandDocument {
  const parsed = record(JSON.parse(text))
  if (parsed === undefined || !Array.isArray(parsed['owners'])) {
    throw new Error(
      'Event input rejected. Where: command document. Saw: missing event or owners. Wanted: { event, owners }. Fix: correct the JSON file.',
    )
  }
  return {
    event: parseEvent(parsed['event']),
    owners: parsed['owners'].map(parseOwner),
  }
}

function optionValue(
  args: readonly string[],
  option: string,
): string | undefined {
  const index = args.indexOf(option)
  return index === -1 ? undefined : args[index + 1]
}

function eventMode(args: readonly string[]): EventMode {
  const value = optionValue(args, '--mode') ?? 'off'
  if (!EVENT_COMMAND_MODES.has(value as EventMode)) {
    throw new Error(
      `Event mode rejected. Where: --mode. Saw: ${value}. Wanted: off or shadow. Fix: correct the command option.`,
    )
  }
  return value as EventMode
}

function policy(mode: EventMode): EventPolicy {
  return { ...EVENT_COMMAND_POLICY, mode }
}

export async function eventDoctor(
  options: EventDoctorOptions = {},
): Promise<ScriptResult> {
  const safeOptions = { __proto__: null, ...options }
  if (safeOptions.fix) {
    ;(safeOptions.store ?? new EventStateStore()).receiptCount()
  }
  const databasePath = getVowenStateDbPath('vowen')
  let stateReady = false
  if (existsSync(databasePath)) {
    const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync
    const database = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const rows = database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('jev_event_queue', 'jev_event_delivery', 'jev_event_dedup', 'jev_event_receipt')",
        )
        .all()
      stateReady = rows.length === 4
    } finally {
      database.close()
    }
  }
  let providerReady = false
  try {
    providerReady =
      (await (
        safeOptions.readCapability ?? readTypeSafeLoopbackCapability
      )()) !== undefined
  } catch {}
  return {
    data: {
      providerReady,
      stateReady,
      status: providerReady && stateReady ? 'ready' : 'unavailable',
    },
    exitCode: 0,
  }
}

function result(data: unknown): ScriptResult {
  if (!isJsonRequested(process.argv.slice(2))) {
    logger.log(JSON.stringify(data, undefined, 2))
  }
  return { data, exitCode: 0 }
}

export async function main(
  args: readonly string[] = getScriptArgs(),
  dependencies: EventCommandDependencies = {},
): Promise<ScriptResult> {
  const command = args[0]
  if (command === 'doctor') {
    if (args.some(arg => arg !== '--fix' && arg !== 'doctor')) {
      throw new Error(
        'Event doctor option rejected. Where: command arguments. Saw: an unknown option. Wanted: doctor or doctor --fix. Fix: correct the command.',
      )
    }
    const doctorResult = await eventDoctor({
      ...dependencies,
      fix: args.includes('--fix'),
    })
    if (!isJsonRequested(process.argv.slice(2))) {
      logger.log(JSON.stringify(doctorResult.data, undefined, 2))
    }
    return doctorResult
  }
  const store = dependencies.store ?? new EventStateStore()
  if (command === 'recover') {
    return result(store.claimDue())
  }
  if (command === 'ack' || command === 'release') {
    const eventId = requiredString(args[1], 'event id')
    if (command === 'ack') {
      return result({ acknowledged: store.acknowledgeQueued(eventId), eventId })
    }
    store.releaseQueued(eventId)
    return result({ eventId, released: true })
  }
  if (command !== 'route' || args[1] === undefined) {
    throw new Error(
      'Event command rejected. Where: command arguments. Saw: no complete subcommand. Wanted: route, recover, ack, release, or doctor. Fix: run pnpm run jev:events --help.',
    )
  }
  const document = parseEventCommandDocument(
    readFileSync(path.resolve(args[1]), 'utf8'),
  )
  const outcome = await orchestrateEvent({
    deliver: dependencies.deliver ?? (async () => false),
    evaluator: dependencies.evaluator ?? evaluateJudgment,
    event: document.event,
    owners: document.owners,
    policy: policy(eventMode(args)),
    store,
  })
  return result(outcome)
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'classifies bounded event metadata while preserving fail-open orchestrator wake behavior',
  help: `Usage: pnpm run jev:events <command> [options]

  route <event.json> [--mode off|shadow]
  recover
  ack <event-id>
  release <event-id>
  doctor [--fix]

The default mode is off. Shadow emits separate advice and preserves the wake.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

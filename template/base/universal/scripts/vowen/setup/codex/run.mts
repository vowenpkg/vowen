/**
 * @file Render the Codex lifecycle hook config from config.json.
 */

import { readFileSync } from 'node:fs'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'

import { CODEX_SPEC_PATH } from '../../paths/setup/codex.mts'

export interface CodexHookEvent {
  readonly matcher?: string | undefined
}

export interface CodexHooksSpec {
  readonly command: string
  readonly events: ReadonlyMap<string, CodexHookEvent>
  readonly generatedDescription: string
  readonly timeoutSeconds: number
}

export function readCodexHooksSpec(
  options: { specPath?: string | undefined } = {},
): CodexHooksSpec {
  const { specPath = CODEX_SPEC_PATH } = options
  return readCodexHooksSpecFile(specPath)
}

function readCodexHooksSpecFile(specPath: string): CodexHooksSpec {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(specPath, 'utf8'))
  } catch {
    throw new Error(
      `Invalid Codex hooks spec. Where: ${specPath}. Saw unparseable JSON; wanted a JSON object. Fix the file's syntax.`,
    )
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(
      `Invalid Codex hooks spec. Where: ${specPath}. Saw a non-object; wanted a JSON object. Fix the file's shape.`,
    )
  }
  const record = parsed as { [key: string]: unknown }
  const command = record['command']
  const generatedDescription = record['generatedDescription']
  const timeoutSeconds = record['timeoutSeconds']
  const events = record['events']
  if (typeof command !== 'string' || command.length === 0) {
    throw new Error(
      `Invalid Codex hooks spec. Where: ${specPath} command. Saw ${String(command)}; wanted a non-empty command. Fix the command field.`,
    )
  }
  if (typeof generatedDescription !== 'string') {
    throw new Error(
      `Invalid Codex hooks spec. Where: ${specPath} generatedDescription. Saw ${typeof generatedDescription}; wanted a string. Fix the generatedDescription field.`,
    )
  }
  if (typeof timeoutSeconds !== 'number') {
    throw new Error(
      `Invalid Codex hooks spec. Where: ${specPath} timeoutSeconds. Saw ${typeof timeoutSeconds}; wanted a number. Fix the timeoutSeconds field.`,
    )
  }
  if (events === null || typeof events !== 'object') {
    throw new Error(
      `Invalid Codex hooks spec. Where: ${specPath} events. Saw a non-object; wanted a map of event names. Fix the events field.`,
    )
  }
  const entries = Object.entries(events as { [key: string]: unknown })
  const resolved = new Map<string, CodexHookEvent>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: name, 1: entry } = entries[i]!
    if (entry === null || typeof entry !== 'object') {
      throw new Error(
        `Invalid Codex hook event. Where: ${specPath} events.${name}. Saw a non-object; wanted an object. Fix the entry.`,
      )
    }
    const matcher = (entry as { [key: string]: unknown })['matcher']
    if (matcher !== undefined && typeof matcher !== 'string') {
      throw new Error(
        `Invalid Codex hook matcher. Where: ${specPath} events.${name}.matcher. Saw ${typeof matcher}; wanted a string. Fix the matcher field.`,
      )
    }
    resolved.set(name, { matcher })
  }
  return {
    command,
    events: resolved,
    generatedDescription,
    timeoutSeconds,
  }
}

export function renderCodexHooksConfig(
  options: { spec?: CodexHooksSpec | undefined } = {},
): string {
  const { spec = readCodexHooksSpec() } = options
  const events = [...spec.events]
  const hooks = new Map<string, unknown>()
  for (let i = 0, { length } = events; i < length; i += 1) {
    const { 0: name, 1: event } = events[i]!
    const entry = {
      hooks: [
        {
          command: `${spec.command} ${name}`,
          timeout: spec.timeoutSeconds,
          type: 'command',
        },
      ],
    }
    hooks.set(
      name,
      event.matcher === undefined
        ? [entry]
        : [{ matcher: event.matcher, ...entry }],
    )
  }
  return stringifyWithFormatting(
    {
      description: spec.generatedDescription,
      hooks: Object.fromEntries(hooks),
    },
    getDefaultFormatting(),
  )
}

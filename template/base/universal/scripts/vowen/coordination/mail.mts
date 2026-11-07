#!/usr/bin/env node
/*
 * @file CLI for the cross-harness coordination mailbox.
 */

import { getScriptArgs } from '../process/script-output.mts'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { isJsonRequested } from '../process/script-meta.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { coordinationStateRoot, REPO_ROOT } from '../paths.mts'
import {
  ensureSafeDirectory,
  existingSafeDirectory,
  sendCoordinationMessage,
} from './mailbox.mts'
import {
  acknowledgeCoordinationMessageResult,
  getCoordinationInbox,
  readCoordinationMessageResult,
} from './mailbox/messages.mts'
import {
  formatCoordinationAcknowledge,
  formatCoordinationInbox,
  formatCoordinationRead,
} from './mailbox/format.mts'
import type { MailboxContext } from './mailbox.mts'
import {
  parseExplicitCoordinationSession,
  readCoordinationIdentity,
} from './identity.mts'
import type { CoordinationHarness } from './identity.mts'

const logger = getDefaultLogger()

interface MailOptions {
  readonly harness?: CoordinationHarness | undefined
  readonly sessionId?: string | undefined
  readonly to?: string | undefined
  readonly text?: string | undefined
  readonly positional?: readonly string[] | undefined
}

function readFlagValue(
  argv: readonly string[],
  index: number,
  previous: string | undefined,
  error: string,
): string {
  const value = argv[index + 1]
  if (previous !== undefined || !value || value.startsWith('-')) {
    throw new Error(error)
  }
  return value
}

export function parseMailOptions(
  verb: string,
  argv: readonly string[],
): MailOptions {
  if (!['ack', 'inbox', 'read', 'send'].includes(verb)) {
    throw new Error('mail needs one of: send, inbox, read, ack.')
  }
  let harness: CoordinationHarness | undefined
  let sessionId: string | undefined
  let to: string | undefined
  let text: string | undefined
  const positional: string[] = []
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const argument = argv[i]!
    if (argument === '--harness') {
      harness = readFlagValue(
        argv,
        i,
        harness,
        'Invalid --harness value.',
      ) as CoordinationHarness
      i += 1
    } else if (argument === '--session') {
      sessionId = readFlagValue(
        argv,
        i,
        sessionId,
        'Invalid --session value. Pass --session only once with a session ID.',
      )
      i += 1
    } else if (argument === '--to') {
      to = readFlagValue(
        argv,
        i,
        to,
        'Pass --to once with a recipient actor ID.',
      )
      i += 1
    } else if (argument === '--text') {
      text = readFlagValue(
        argv,
        i,
        text,
        'Pass --text once with a message that does not start with a dash.',
      )
      i += 1
    } else if (argument.startsWith('-')) {
      throw new Error(`Unknown mail option: ${argument}`)
    } else {
      positional.push(argument)
    }
  }
  const identity = parseExplicitCoordinationSession(argv)
  if ('error' in identity) {
    throw new Error(identity.error)
  }
  return { harness, sessionId, to, text, positional }
}

function messageContext(config: MailOptions): MailboxContext {
  const opts = { __proto__: null, ...config } as typeof config
  const identity = readCoordinationIdentity({
    ...(opts.harness ? { harness: opts.harness } : {}),
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
  })
  if (!identity) {
    throw new Error(
      'Mailbox actions need a session identity. Fix: expose a native session ID or pass --harness <name> --session <id>.',
    )
  }
  return {
    actorId: identity.actorId,
    harness: identity.harness,
    repoRoot: REPO_ROOT,
  }
}

function emitResult(value: unknown): void {
  logger.log(JSON.stringify(value))
}

function sendMessage(
  context: MailboxContext,
  config: MailOptions,
  output: { readonly json: boolean },
): number {
  const options = { __proto__: null, ...config } as MailOptions
  if (!options.to || !options.text || options.positional?.length) {
    throw new Error('mail send needs --to <actor-id> and --text <message>.')
  }
  const queued = sendCoordinationMessage(context, options.to, options.text)
  if (output.json) {
    emitResult({ ...queued, status: 'pending' })
  } else {
    logger.log(
      `Queued message ${queued.id}; recipient session ${queued.recipientPresence}.`,
    )
  }
  return 0
}

function showInbox(
  context: MailboxContext,
  config: MailOptions,
  output: { readonly json: boolean },
): number {
  const options = { __proto__: null, ...config } as MailOptions
  if (options.positional?.length || options.to || options.text) {
    throw new Error('mail inbox accepts only session identity options.')
  }
  const result = getCoordinationInbox(context)
  logger.log(
    output.json ? JSON.stringify(result) : formatCoordinationInbox(result),
  )
  return 0
}

function readOrAcknowledge(
  verb: 'ack' | 'read',
  context: MailboxContext,
  config: MailOptions,
  output: { readonly json: boolean },
): number {
  const options = { __proto__: null, ...config } as MailOptions
  const { 0: id } = options.positional ?? []
  if (!id || options.positional?.length !== 1 || options.to || options.text) {
    throw new Error(`mail ${verb} needs a message ID.`)
  }
  if (verb === 'read') {
    const result = readCoordinationMessageResult(context, id)
    logger.log(
      output.json ? JSON.stringify(result) : formatCoordinationRead(result),
    )
  } else {
    const result = acknowledgeCoordinationMessageResult(context, id)
    logger.log(
      output.json
        ? JSON.stringify(result)
        : formatCoordinationAcknowledge(result),
    )
  }
  return 0
}

function executeMailCommand(
  verb: string,
  context: MailboxContext,
  config: MailOptions,
  output: { readonly json: boolean },
): number {
  const options = { __proto__: null, ...config } as MailOptions
  if (verb === 'send') {
    return sendMessage(context, options, { json: output.json })
  }
  if (verb === 'inbox') {
    return showInbox(context, options, { json: output.json })
  }
  return readOrAcknowledge(verb as 'ack' | 'read', context, options, {
    json: output.json,
  })
}

function runDoctor(
  args: readonly string[],
  output: { readonly json: boolean },
): number {
  if (args.some(argument => argument !== '--fix')) {
    throw new Error('mail doctor accepts only --fix.')
  }
  const root = coordinationStateRoot(REPO_ROOT)
  const shouldFix = args.includes('--fix')
  if (shouldFix) {
    ensureSafeDirectory(root, root)
    logger.log(
      output.json
        ? JSON.stringify({ initialized: true, fixed: true })
        : 'Coordination storage is ready.',
    )
    return 0
  }
  if (existingSafeDirectory(root, root)) {
    logger.log(
      output.json
        ? JSON.stringify({ initialized: true, fixed: false })
        : 'Coordination storage is ready.',
    )
    return 0
  }
  logger.log(
    output.json
      ? JSON.stringify({ initialized: false, fixed: false })
      : 'Coordination storage is not initialized. Run mail doctor --fix.',
  )
  return 0
}

export function main(
  options: { readonly argv?: readonly string[] | undefined } = {},
): number {
  const json = isJsonRequested(process.argv)
  try {
    const argv = options.argv ?? getScriptArgs()
    const [verb, ...rest] = argv
    if (verb === 'doctor') {
      return runDoctor(rest, { json })
    }
    const config = parseMailOptions(verb ?? '', rest)
    const context = messageContext(config)
    return executeMailCommand(verb!, context, config, { json })
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Mailbox action failed.'
    if (json) {
      emitResult({ ok: false, exitCode: 2, error: message })
    } else {
      logger.error(message)
    }
    return 2
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'send and receive bounded cross-harness coordination messages',
  help: `Usage: node scripts/vowen/coordination/mail.mts <verb> [args]

  send --to <actor-id> --text <message>  send an untrusted coordination message
  inbox                                  list received messages
  read <message-id>                      read and mark a message as read
  ack <message-id>                       acknowledge receipt
  doctor [--fix]                         inspect or initialize local storage
  --harness claude|codex|opencode --session <id>  explicit caller identity`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

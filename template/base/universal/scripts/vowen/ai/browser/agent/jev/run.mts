#!/usr/bin/env node

import { prepareBrowserJevAdapter } from './adapter.mts'
import { routeManualBrowserTaskAction } from './integration.mts'
import { browserJevTextIsSafe } from './observation.mts'
import { DEFAULT_BROWSER_JEV_POLICY } from './policy.mts'
import { unavailableBrowserJevSelection } from './service.mts'
import type { BrowserJevAdapterOptions } from './adapter.mts'
import type { BrowserJevSelection } from './types.mts'
import { withBrowserTask } from '../../bridge.mts'
import type { BrowserTask } from '../../bridge.mts'
import { getScriptArgs } from '../../../../process/script-output.mts'
import { isMainModule } from '../../../../process/is-main-module.mts'
import { runMain } from '../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../process/main/run.mts'

interface BrowserJevAdviceArguments {
  readonly enabled: boolean
  readonly externalTransmissionAccepted: boolean
  readonly instruction: string
  readonly targetUrl: string
  readonly taskName: string
}

export interface BrowserJevAdviceDependencies {
  readonly evaluateJudgment?:
    | BrowserJevAdapterOptions['evaluateJudgment']
    | undefined
  readonly readCapability?:
    | BrowserJevAdapterOptions['readCapability']
    | undefined
  readonly signal?: AbortSignal | undefined
  readonly withBrowserTask?: typeof withBrowserTask | undefined
}

export interface BrowserJevAdviceResult {
  readonly executed: false
  readonly mode: 'manual'
  readonly selection: BrowserJevSelection
}

function parseBrowserJevAdviceArguments(
  argv: readonly string[],
): BrowserJevAdviceArguments {
  const flags = new Set<string>()
  const values = new Map<string, string>()
  const flagNames = new Set(['--accept-external-transmission', '--enable'])
  const valueNames = new Set(['--instruction', '--target-url', '--task-name'])
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (flagNames.has(argument)) {
      if (flags.has(argument)) {
        throw new Error(
          'Browser advice command is invalid. Where: command flags. Saw: a duplicate flag; wanted each flag once. Fix: remove the duplicate.',
        )
      }
      flags.add(argument)
      continue
    }
    if (!valueNames.has(argument) || values.has(argument)) {
      throw new Error(
        'Browser advice command is invalid. Where: command options. Saw: an unknown or duplicate option; wanted documented options once. Fix: correct the command.',
      )
    }
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) {
      throw new Error(
        'Browser advice command is invalid. Where: option value. Saw: a missing value; wanted bounded text. Fix: supply the option value.',
      )
    }
    values.set(argument, value)
    index += 1
  }
  const instruction = values.get('--instruction')
  const targetUrl = values.get('--target-url')
  const taskName = values.get('--task-name')
  if (!instruction || !targetUrl || !taskName) {
    throw new Error(
      'Browser advice command is incomplete. Where: required options. Saw: a missing task, target, or instruction; wanted all three. Fix: supply each required option.',
    )
  }
  return {
    enabled: flags.has('--enable'),
    externalTransmissionAccepted: flags.has('--accept-external-transmission'),
    instruction,
    targetUrl,
    taskName,
  }
}

function browserJevAdviceFallback(reason: string): BrowserJevAdviceResult {
  return {
    executed: false,
    mode: 'manual',
    selection: unavailableBrowserJevSelection(reason),
  }
}

export async function runBrowserJevAdvice(
  argv: readonly string[],
  dependencies: BrowserJevAdviceDependencies = {},
): Promise<BrowserJevAdviceResult> {
  const input = parseBrowserJevAdviceArguments(argv)
  if (!browserJevTextIsSafe(input.instruction)) {
    return browserJevAdviceFallback('unsafe-task')
  }
  const adapter = await prepareBrowserJevAdapter({
    enabled: input.enabled,
    evaluateJudgment: dependencies.evaluateJudgment,
    externalTransmissionAccepted: input.externalTransmissionAccepted,
    readCapability: dependencies.readCapability,
    signal: dependencies.signal,
  })
  if (!adapter.ok) {
    return browserJevAdviceFallback(adapter.reason)
  }
  const runTask = dependencies.withBrowserTask ?? withBrowserTask
  try {
    return await runTask(
      { targetUrl: input.targetUrl, taskName: input.taskName },
      async (task: BrowserTask) => {
        const routed = await routeManualBrowserTaskAction(
          {
            observeStructured:
              task.observeStructured ??
              (async () => {
                throw new Error('structured observation unavailable')
              }),
            sessionId: task.sessionId,
          },
          input.instruction,
          {
            evaluateJudgment: adapter.evaluateJudgment,
            policy: { ...DEFAULT_BROWSER_JEV_POLICY, mode: 'manual' },
            signal: dependencies.signal,
          },
        )
        return {
          __proto__: null,
          executed: false,
          mode: 'manual',
          selection: routed.selection,
        }
      },
    )
  } catch {
    return browserJevAdviceFallback('browser-unavailable')
  }
}

export async function main(
  options: {
    readonly argv?: readonly string[] | undefined
    readonly dependencies?: BrowserJevAdviceDependencies | undefined
  } = {},
): Promise<BrowserJevAdviceResult> {
  return await runBrowserJevAdvice(
    options.argv ?? getScriptArgs(),
    options.dependencies,
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'returns bounded manual browser action advice through the shared typed judgment service',
  help: `Usage: pnpm run chrome:advice --enable --accept-external-transmission \\
  --target-url <url> --task-name <name> --instruction <instruction>

The command observes the shared browser task and returns advice without browser
actions or confirmations.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    async () => ({ __proto__: null, exitCode: 0, data: await main() }),
    SCRIPT_META,
  )
}

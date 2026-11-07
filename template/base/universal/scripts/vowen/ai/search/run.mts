#!/usr/bin/env node
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { createFffSearchBackend } from '../../mcp/fff/client.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { parseArgs } from '../../util/parse-args.mts'
import { verifyTypeSafeLocalModels } from '../balancer/typesafe-client.mts'
import { explicitJudgmentEgressAccepted } from '../typed-judgment/egress.mts'
import { runCodeSearch } from './controller.mts'
import { MAX_QUERY_BYTES } from './candidates.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { CodeSearchResult } from './types.mts'

export interface CodeSearchCommandOptions {
  readonly root?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly createBackend?: typeof createFffSearchBackend | undefined
  readonly search?: typeof runCodeSearch | undefined
  readonly repairBackend?:
    | ((signal: AbortSignal) => void | Promise<void>)
    | undefined
  readonly verifyJudgment?: (() => Promise<void>) | undefined
}

export function parseCodeSearchArgs(args: readonly string[]) {
  const allowSend = explicitJudgmentEgressAccepted(args)
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: { send: { type: 'boolean' }, fix: { type: 'boolean' } },
  })
  const query = positionals[0]?.trim()
  const doctor = query === 'doctor'
  if (
    positionals.length !== 1 ||
    !query ||
    Buffer.byteLength(query) > MAX_QUERY_BYTES ||
    /[\x00-\x1f\x7f]/u.test(query) ||
    (values['fix'] === true && !doctor) ||
    (doctor && allowSend)
  ) {
    throw new TypeError(
      'Code search input rejected. Where: search:code arguments. Saw: an invalid query or option combination; wanted: one bounded query, or doctor with optional --fix. Fix: run pnpm run search:code --help.',
    )
  }
  return {
    __proto__: null,
    allowSend,
    doctor,
    fix: values['fix'] === true,
    query,
  }
}

async function repairFffBackend(signal: AbortSignal): Promise<void> {
  await spawn(
    process.execPath,
    [fileURLToPath(new URL('../../setup/fff.mts', import.meta.url))],
    {
      signal,
      stdio: 'pipe',
    },
  )
}

function awaitSearchOperation<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    operation.then(
      value => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
    if (signal.aborted) {
      abort()
    }
  })
}

async function codeSearchDoctor(
  config: CodeSearchCommandOptions & {
    readonly fix: boolean
    readonly signal: AbortSignal
  },
) {
  const { fix, signal } = config
  const opts = { __proto__: null, ...config }
  if (fix) {
    const repair = opts.repairBackend ?? repairFffBackend
    await awaitSearchOperation(Promise.resolve(repair(signal)), signal)
  }
  let fffAvailable = false
  let jevAvailable = false
  try {
    const createBackend = opts.createBackend ?? createFffSearchBackend
    const backend = await createBackend({
      root: opts.root ?? REPO_ROOT,
      signal,
    })
    try {
      fffAvailable = true
    } finally {
      await backend.close()
    }
  } catch {
    signal.throwIfAborted()
  }
  signal.throwIfAborted()
  try {
    const verify =
      opts.verifyJudgment ??
      (() => verifyTypeSafeLocalModels({ timeoutMs: 5000 }))
    await awaitSearchOperation(verify(), signal)
    jevAvailable = true
  } catch {
    signal.throwIfAborted()
  }
  return {
    __proto__: null,
    exitCode: fffAvailable ? 0 : 1,
    data: {
      fffAvailable,
      jevAvailable,
      fallbackAvailable: fffAvailable,
      fixes: [
        ...(!fffAvailable
          ? ['Run pnpm run search:code doctor --fix to install pinned FFF.']
          : []),
        ...(!jevAvailable
          ? ['Run pnpm run ai-balancer:service refresh to restore Jev.']
          : []),
      ],
    },
  }
}

function searchExitCode(status: CodeSearchResult['status']): number {
  if (status === 'aborted') {
    return 130
  }
  if (status === 'timed_out') {
    return 124
  }
  return status === 'error' ? 1 : 0
}

function cancelledSearch(signal: AbortSignal) {
  const status =
    signal.reason instanceof DOMException &&
    signal.reason.name === 'TimeoutError'
      ? 'timed_out'
      : 'aborted'
  const data: CodeSearchResult = {
    status,
    strategy: 'fallback',
    actions: [],
    evidence: [],
    errors: [status],
    rounds: 0,
  }
  return { __proto__: null, exitCode: searchExitCode(status), data }
}

export async function codeSearchCommand(
  args: readonly string[],
  options: CodeSearchCommandOptions = {},
) {
  const input = parseCodeSearchArgs(args)
  const deadline = AbortSignal.timeout(30_000)
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline
  try {
    signal.throwIfAborted()
    if (input.doctor) {
      return await codeSearchDoctor({ ...options, fix: input.fix, signal })
    }
    const createBackend = options.createBackend ?? createFffSearchBackend
    const root = options.root ?? REPO_ROOT
    const backend = await createBackend({ root, signal })
    try {
      const result = await (options.search ?? runCodeSearch)(
        { query: input.query, root, signal, allowSend: input.allowSend },
        { backend },
      )
      if (signal.aborted) {
        return cancelledSearch(signal)
      }
      return {
        __proto__: null,
        exitCode: searchExitCode(result.status),
        data: result,
      }
    } finally {
      await backend.close()
    }
  } catch (error) {
    if (signal.aborted) {
      return cancelledSearch(signal)
    }
    throw error
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'searches repository code through bounded FFF queries with optional Jev selection',
  help: 'Usage: pnpm run search:code "query" [--send] [--json]\n       pnpm run search:code doctor [--fix] [--json]\n\n  --send  send bounded query and evidence to the configured Jev provider\n  Without --send, searches use bounded deterministic FFF selection.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => codeSearchCommand(getScriptArgs()), SCRIPT_META)
}

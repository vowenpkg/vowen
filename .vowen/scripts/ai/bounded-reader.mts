#!/usr/bin/env node
import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { clearReaderDigests } from './bounded-reader/cache.mts'
import { readerError } from './bounded-reader/errors.mts'
import { runBoundedReader } from './bounded-reader/run.mts'
import { runReaderWeb } from './bounded-reader/web/run.mts'

import type { ReaderWebRunInput } from './bounded-reader/web/run.mts'
import type { ReaderRunInput } from './bounded-reader/run.mts'
import type { ReaderExclusion } from './bounded-reader/selection.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Read selected files or webpages through a tool-less worker and cache a bounded, cited digest.',
  help: `Usage: pnpm run ai:read --provider <fireworks-ai|synthetic> --model <id> --question <text> (<file...> | --url <https-url>)
  --repository <path>  Repository root for file inputs (default: current directory).
  --url <https-url>    Read a public webpage; repeat for up to four URLs.
  --discover          Select relevant llms.txt links for webpage inputs.
  --inspect            Read a matching cache entry without invoking a worker.
  --clear-cache        Remove bounded-reader cache entries only.
  --json               Results are always JSON.
Webpage inputs cannot accompany files or --repository. Web reading checks robots.txt and uses no browser credentials.
Ignored paths require approval on an interactive terminal. Noninteractive calls return needs-approval before reading them.
Provider credentials use the existing vowen credential store. No parent conversation or tools are sent.`,
  json: 'native',
}

function readerModelArguments(config: {
  provider?: string | undefined
  model?: string | undefined
  question?: string | undefined
}): Pick<ReaderRunInput, 'provider' | 'model' | 'question'> {
  const { provider, model, question } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (
    (provider !== 'fireworks-ai' && provider !== 'synthetic') ||
    !model?.trim() ||
    !question?.trim()
  ) {
    throw readerError(
      'READER_ARGUMENTS',
      'provider, model, and question are required',
    )
  }
  return { provider, model, question }
}

export function parseReaderArguments(
  argv: readonly string[],
): ReaderRunInput | ReaderWebRunInput | 'clear-cache' {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      question: { type: 'string' },
      repository: { type: 'string' },
      url: { type: 'string', multiple: true },
      discover: { type: 'boolean' },
      inspect: { type: 'boolean' },
      'clear-cache': { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  if (values['clear-cache']) {
    if (
      positionals.length > 0 ||
      Object.keys(values).some(key => key !== 'clear-cache' && key !== 'json')
    ) {
      throw readerError(
        'READER_ARGUMENTS',
        '--clear-cache cannot accompany reader inputs',
      )
    }
    return 'clear-cache'
  }
  const model = readerModelArguments(values)
  if (positionals.length === 0 && !values.url?.length) {
    throw readerError('READER_ARGUMENTS', 'files or URLs are required')
  }
  if (values.url?.length) {
    if (
      positionals.length ||
      values.repository !== undefined ||
      values.url.length > 4 ||
      values.url.some(url => !url.trim())
    ) {
      throw readerError(
        'READER_ARGUMENTS',
        'one to four URLs cannot accompany files or --repository',
      )
    }
    return {
      urls: values.url,
      discover: values.discover,
      ...model,
      inspect: values.inspect,
    }
  }
  if (values.discover) {
    throw readerError('READER_ARGUMENTS', '--discover requires --url')
  }
  return {
    repository: values.repository ?? REPO_ROOT,
    paths: positionals,
    ...model,
    inspect: values.inspect,
  }
}

export async function promptReaderApproval(
  exclusions: readonly ReaderExclusion[],
  input: Pick<ReaderRunInput, 'provider' | 'model' | 'question'>,
): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    return false
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  })
  try {
    process.stderr.write(
      `Reader request: ${JSON.stringify({ provider: input.provider, model: input.model, question: input.question })}\nThese files are excluded from bulk reading:\n${JSON.stringify(exclusions, null, 2)}\n`,
    )
    const answer = await terminal.question(
      'Read these exact files and send their contents to the selected provider for this question? Type yes to approve: ',
    )
    return answer.trim().toLowerCase() === 'yes'
  } finally {
    terminal.close()
  }
}

export async function main(): Promise<number> {
  try {
    const input = parseReaderArguments(process.argv.slice(2))
    if (input === 'clear-cache') {
      await clearReaderDigests()
      process.stdout.write(`${JSON.stringify({ status: 'cleared' })}\n`)
      return 0
    }
    const result =
      'urls' in input
        ? await runReaderWeb(input)
        : await runBoundedReader({
            ...input,
            approve: exclusions => promptReaderApproval(exclusions, input),
          })
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return result.status === 'needs-approval'
      ? 2
      : result.status === 'cache-miss'
        ? 3
        : 0
  } catch (error) {
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : 'READER_FAILED'
    process.stdout.write(`${JSON.stringify({ status: 'error', code })}\n`)
    return 1
  }
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

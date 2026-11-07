import { readFileSync } from 'node:fs'

import {
  bareDoubleDashMessage,
  describeManifestText,
  hasBareDoubleDash,
  helpRequest,
  helpText,
  isJsonRequested,
} from '../script-meta.mts'
import type { ScriptMeta } from '../script-meta.mts'
import { renderScriptResult, ScriptExit } from '../script-result.mts'
import type { ScriptResult } from '../script-result.mts'
function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

export type { ScriptMeta } from '../script-meta.mts'

type MainFn = () =>
  | number
  | void
  | ScriptResult
  | Promise<number | void | ScriptResult>

function scriptVersion(): string {
  try {
    const value: unknown = JSON.parse(readFileSync('package.json', 'utf8'))
    if (
      value !== null &&
      typeof value === 'object' &&
      'version' in value &&
      typeof value.version === 'string'
    ) {
      return value.version
    }
  } catch {}
  return '0.0.0'
}

function writeLine(text: string): void {
  process.stdout.write(`${text}\n`)
}

export function runMainMinimal(main: MainFn, meta: ScriptMeta): void {
  void runMainMinimalAsync(main, meta)
}

export async function runMainMinimalAsync(
  main: MainFn,
  meta: ScriptMeta,
): Promise<void> {
  const argv = process.argv.slice(2)
  const json = isJsonRequested(argv)
  const request = helpRequest(argv)
  const name = process.argv[1]?.split('/').pop() ?? 'script'
  if (request) {
    writeLine(
      request === 'describe' && json
        ? describeManifestText(meta, { name, version: scriptVersion() })
        : helpText(request, meta),
    )
    process.exitCode = 0
    return
  }
  try {
    if (hasBareDoubleDash(argv)) {
      throw new Error(bareDoubleDashMessage(name))
    }
    if (json && !meta.json) {
      throw new Error('This script has not declared JSON execution support.')
    }
    await invokeMinimalMain(main, meta)
  } catch (error) {
    const message = errorMessage(error)
    const exitCode = error instanceof ScriptExit ? error.exitCode : 1
    process.exitCode = exitCode
    if (json) {
      writeLine(renderScriptResult({ exitCode, error: message }))
    } else {
      process.stderr.write(`${message}\n`)
    }
  }
}

async function invokeMinimalMain(
  main: MainFn,
  meta: ScriptMeta,
): Promise<void> {
  const json = isJsonRequested(process.argv.slice(2))
  const result = await main()
  const code =
    typeof result === 'object' && result !== null ? result.exitCode : result
  if (typeof code === 'number') {
    process.exitCode = code
  } else if (!process.exitCode) {
    process.exitCode = 0
  }
  if (json && meta.json === 'result') {
    writeLine(
      renderScriptResult({
        ...(typeof result === 'object' && result !== null ? result : {}),
        exitCode: Number(process.exitCode ?? 0),
      }),
    )
  } else if (!json && typeof result === 'object' && result?.error) {
    process.stderr.write(`${result.error}\n`)
  }
}

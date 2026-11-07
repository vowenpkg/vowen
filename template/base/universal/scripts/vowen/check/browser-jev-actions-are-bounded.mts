#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { BROWSER_JEV_OPERATIONS } from '../ai/browser/agent/jev/types.mts'
import { BROWSER_JEV_SOURCE_DIR } from '../paths/chrome.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const BROWSER_OPERATION_COUNT = 9
const FORBIDDEN_SOURCE = [
  /\.click\s*\(/u,
  /\.dispatchEvent\s*\(/u,
  /\.evaluate\s*\(/u,
  /\.goto\s*\(/u,
  /\.type\s*\(/u,
  /browser\/open-url/u,
  /bridge\/(?:runtime|transport)/u,
  /remote-debug/iu,
  /session\.start/u,
]

export function browserJevBoundaryErrors(
  files: Readonly<Record<string, string>>,
  options?: { readonly operations?: readonly string[] | undefined } | undefined,
): string[] {
  const configuration = {
    __proto__: null,
    ...options,
  }
  const { operations = BROWSER_JEV_OPERATIONS } = configuration
  const errors: string[] = []
  if (
    operations.length !== BROWSER_OPERATION_COUNT ||
    new Set(operations).size !== BROWSER_OPERATION_COUNT ||
    operations.some(operation => !/^[A-Z]+(?:_[A-Z]+)*$/u.test(operation))
  ) {
    errors.push('operation catalog must contain nine unique uppercase labels')
  }
  for (const [file, source] of Object.entries(files)) {
    for (
      let index = 0, { length } = FORBIDDEN_SOURCE;
      index < length;
      index += 1
    ) {
      const pattern = FORBIDDEN_SOURCE[index] as RegExp
      if (pattern.test(source)) {
        errors.push(
          `${file} contains executable browser control ${pattern.source}`,
        )
      }
    }
  }
  return errors
}

function browserJevSources(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    readdirSync(BROWSER_JEV_SOURCE_DIR)
      .filter(file => file.endsWith('.mts'))
      .map(file => [
        file,
        readFileSync(path.join(BROWSER_JEV_SOURCE_DIR, file), 'utf8'),
      ]),
  )
}

export async function main(): Promise<number> {
  const errors = browserJevBoundaryErrors(browserJevSources())
  if (errors.length === 0) {
    return 0
  }
  logger.error(
    `Browser JEV action boundary failed. Saw: ${errors.join('; ')}. Wanted: decision-only code with nine unique uppercase operation labels. Fix: remove browser execution or correct the operation catalog.`,
  )
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that browser JEV routing remains bounded and cannot control a browser directly',
  help: 'Usage: node scripts/vowen/check/browser-jev-actions-are-bounded.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

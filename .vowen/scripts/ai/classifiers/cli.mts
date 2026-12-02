#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { CLASSIFIERS_BY_ID } from './catalog.mts'
import { validateClassifierRevision } from './revision.mts'
import { classifierRevisionEvidenceValue } from './schema.mts'
import type { ClassifierRevisionEvidence } from './types.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

export function parseClassifierRevisionEvidence(
  text: string,
): ClassifierRevisionEvidence {
  const parsed: unknown = JSON.parse(text)
  return classifierRevisionEvidenceValue(parsed)
}

export function main(): number {
  const args = getScriptArgs()
  if (args.length !== 1) {
    throw new Error(
      'Classifier revision input missing. Where: command arguments. Saw: an invalid path count. Wanted: one recorded evidence JSON path. Fix: run pnpm run jev:revision <file>.',
    )
  }
  const evidence = parseClassifierRevisionEvidence(
    readFileSync(path.resolve(args[0]!), 'utf8'),
  )
  const verdict = validateClassifierRevision(evidence, CLASSIFIERS_BY_ID)
  writeScriptStdout(`${JSON.stringify(verdict, undefined, 2)}\n`)
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks a bounded classifier question revision against recorded offline benchmark evidence',
  help: 'Usage: pnpm run jev:revision <recorded-revision.json> [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

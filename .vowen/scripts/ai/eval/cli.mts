#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { Value } from '@sinclair/typebox/value'

import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { createBenchmarkReceipt } from './receipt.mts'
import { BenchmarkDocumentSchema } from './schema.mts'
import type { BenchmarkDocument } from './types.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

export function parseBenchmarkDocument(text: string): BenchmarkDocument {
  const parsed: unknown = JSON.parse(text)
  if (!Value.Check(BenchmarkDocumentSchema, parsed)) {
    throw new Error(
      'Benchmark input rejected. Where: classifier benchmark document. Saw: a value outside the case and run schema. Wanted: a complete BenchmarkDocument. Fix: correct the recorded input and retry.',
    )
  }
  return parsed as BenchmarkDocument
}

export async function main(): Promise<number> {
  const args = getScriptArgs()
  if (args.length !== 1) {
    throw new Error(
      'Benchmark input missing. Where: command arguments. Saw: no single JSON path. Wanted: one recorded BenchmarkDocument path. Fix: run pnpm run jev:benchmark <file>.',
    )
  }
  const documentPath = path.resolve(args[0]!)
  const document = parseBenchmarkDocument(readFileSync(documentPath, 'utf8'))
  const receipt = createBenchmarkReceipt(document)
  writeScriptStdout(`${JSON.stringify(receipt, undefined, 2)}\n`)
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'validates recorded classifier runs and emits a provenance-bound aggregate receipt',
  help: 'Usage: pnpm run jev:benchmark <recorded-benchmark.json> [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

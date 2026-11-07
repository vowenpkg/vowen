#!/usr/bin/env node
/**
 * @file `external-tools list` — print every tool across the shipped manifests
 *   (or a single `--target`) as `name  version  (kind)`. Read-only; never
 *   writes. Fail-soft: an unreadable manifest is skipped with a logged reason,
 *   never a raw throw.
 *   Usage: node scripts/vowen/external-tools/list.mts [--target <file>]
 */

import { getScriptArgs, writeScriptStdout } from '../process/script-output.mts'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getScriptLogger } from '../process/script-output.mts'

import {
  listTools,
  loadManifest,
  relPath,
  requireValue,
  resolveTargets,
} from './_shared.mts'

import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export interface ListConfig {
  target: string | undefined
}

export function parseArgs(argv: string[] = getScriptArgs()): ListConfig {
  const opts: ListConfig = { target: undefined }
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const a = argv[i]!
    if (a === '--target') {
      opts.target = requireValue(argv, i, '--target')
      i += 1
    } else {
      throw new Error(`Unknown argument: ${a}`)
    }
  }
  return opts
}

export async function main(argv: string[] = getScriptArgs()): Promise<number> {
  const opts = parseArgs(argv)
  const targets = resolveTargets({ target: opts.target })
  if (targets.length === 0) {
    logger.error('No external-tools.json manifests found.')
    return 1
  }
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const target = targets[i]!
    let content
    try {
      content = (await loadManifest(target)).content
    } catch (e) {
      logger.error(`Skipping unreadable ${relPath(target)}: ${errorMessage(e)}`)
      continue
    }
    writeScriptStdout(`# ${relPath(target)}\n`)
    const summaries = listTools(content)
    for (let j = 0, { length: rows } = summaries; j < rows; j += 1) {
      const s = summaries[j]!
      writeScriptStdout(`${s.name.padEnd(22)} ${s.version}  (${s.kind})\n`)
    }
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'print every external tool across the shipped manifests as name, version, kind',
  help: `Usage: node scripts/vowen/external-tools/list.mts [flags]
  --target <file>  limit the listing to one manifest file`,
  json: 'result',
}

// Guarded so importing this module, the unit test, doesn't run the CLI.
if (import.meta.main) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */

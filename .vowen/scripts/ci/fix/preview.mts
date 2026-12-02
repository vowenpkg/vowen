import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'

import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import {
  admitCiFixControl,
  isCiFixControlContext,
  isCiFixControlSnapshot,
} from './control.mts'
import { parseCiFixAggregateSnapshot } from './task/snapshot.mts'

export async function previewCiFixAdmission(
  filePath: string,
): Promise<ScriptResult> {
  let envelope: unknown
  try {
    envelope = JSON.parse(await readFile(filePath, 'utf8')) as unknown
  } catch {
    return {
      exitCode: 2,
      error:
        'Preview input invalid. Where: input file. Saw: unreadable or malformed JSON; wanted: a control and context object. Fix: provide valid JSON with --input.',
    }
  }
  if (
    typeof envelope !== 'object' ||
    envelope === null ||
    Array.isArray(envelope)
  ) {
    return {
      exitCode: 2,
      error:
        'Preview input invalid. Where: envelope. Saw: non-object; wanted: control and context. Fix: provide the documented JSON object.',
    }
  }
  const record = envelope as Record<string, unknown>
  const control = record['control']
  const context = record['context']
  if (
    !('control' in record) ||
    typeof context !== 'object' ||
    context === null ||
    Array.isArray(context)
  ) {
    return {
      exitCode: 2,
      error:
        'Preview input invalid. Where: envelope. Saw: missing control or context; wanted: both fields. Fix: provide the documented JSON object.',
    }
  }
  if (!isCiFixControlSnapshot(control) || !isCiFixControlContext(context)) {
    return {
      exitCode: 2,
      error:
        'Preview input invalid. Where: control or context. Saw: incomplete or malformed fields; wanted: a complete snapshot and admission context. Fix: provide valid control and context fields.',
    }
  }
  const decision = admitCiFixControl(control, context)
  return {
    exitCode: 0,
    data: {
      decision,
      previewOnly: true,
      durable: false,
      writeAuthorized: false,
    },
  }
}

export async function previewCiFixSnapshot(
  filePath: string,
): Promise<ScriptResult> {
  try {
    const snapshot = parseCiFixAggregateSnapshot(
      JSON.parse(await readFile(filePath, 'utf8')) as unknown,
    )
    return {
      exitCode: 0,
      data: {
        previewOnly: true,
        durable: false,
        writeAuthorized: false,
        summary: {
          revision: snapshot.revision,
          controlMode: snapshot.control.mode,
          tasks: snapshot.tasks.length,
          reservations: snapshot.reservations.length,
          outbox: snapshot.outbox.length,
          operations: snapshot.operations.length,
        },
      },
    }
  } catch {
    return {
      exitCode: 2,
      error:
        'Snapshot preview failed. Where: input file. Saw: unreadable or invalid aggregate; wanted: a bounded snapshot with valid references. Fix: correct the snapshot and retry.',
    }
  }
}

export async function main(
  options: {
    argv?: readonly string[] | undefined
  } = {},
): Promise<ScriptResult> {
  const argv = options.argv ?? getScriptArgs()
  const { values } = parseArgs({
    args: [...argv],
    allowPositionals: false,
    strict: true,
    options: {
      input: { type: 'string' },
      snapshot: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  })
  if (values.snapshot !== undefined) {
    if (values.input !== undefined || !values.snapshot.trim()) {
      throw new Error(
        'Preview input failed. Where: command options. Saw: conflicting or empty input; wanted: one input mode. Fix: pass either --input or --snapshot with a file path.',
      )
    }
    return previewCiFixSnapshot(values.snapshot)
  }
  if (!values.input?.trim()) {
    throw new Error(
      'Preview input failed. Where: --input. Saw: missing file path; wanted: a JSON input file. Fix: pass --input with the file path.',
    )
  }
  return previewCiFixAdmission(values.input)
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'preview CI fix stop-control admission from a read-only JSON snapshot',
  help: 'Usage: pnpm run ci:fix:preview (--input <file> | --snapshot <file>) --json\nReads control/context or validates an aggregate snapshot. This command has no dispatch or state-write authority.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

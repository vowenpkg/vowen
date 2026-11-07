#!/usr/bin/env node

// oxlint-disable-next-line keel/prefer-async-spawn -- native child
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { access, readdir } from 'node:fs/promises'
import path from 'node:path'

import { KEEL_CACHE_DIR } from './paths/runtime.mts'
import { runMainMinimal } from './process/bootstrap/run.mts'
import { readAvailabilityTable } from './ai/provider-availability.mts'
import { claudeSettingsPath } from './ai/claude-model.mts'
import { shortModelName } from './spend/offload.mts'
import { spendReportPath } from './spend/report/path.mts'
import { formatSpendStatusline } from './spend/statusline-render.mts'
import { writeStatusline } from './statusline/output.mts'
import { readNativeStatuslineBudget } from './statusline/budget.mts'
import { readStatuslinePayload } from './statusline/payload.mts'
import {
  parseStatuslineSession,
  statuslineTerminal,
} from './statusline/session.mts'
import {
  parseSpendSnapshot,
  snapshotProviderSpends,
} from './statusline/snapshot.mts'
import type { SpendSnapshot } from './statusline/snapshot.mts'

const SPEND_CACHE_DIR = path.join(KEEL_CACHE_DIR, 'socket-model-cost')
const SPEND_CACHE_TTL_MS = 300_000
function monthStartMs(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime()
}

async function readSnapshot(
  windowFromMs: number,
  nowMs: number,
  allowStale = false,
): Promise<SpendSnapshot | undefined> {
  let files: string[]
  try {
    files = await readdir(SPEND_CACHE_DIR)
  } catch {
    return undefined
  }
  let freshest: SpendSnapshot | undefined
  for (let i = 0, { length } = files; i < length; i += 1) {
    const name = files[i]!
    if (!name.endsWith('.json')) {
      continue
    }
    try {
      const parsed = parseSpendSnapshot(
        readFileSync(path.join(SPEND_CACHE_DIR, name), 'utf8'),
      )
      if (
        parsed &&
        parsed.windowFromMs === windowFromMs &&
        parsed.measuredAtMs <= nowMs &&
        (freshest === undefined || parsed.measuredAtMs > freshest.measuredAtMs)
      ) {
        freshest = parsed
      }
    } catch {
      // A malformed snapshot file is "nothing measured", never a thrown entry.
    }
  }
  if (freshest === undefined) {
    return undefined
  }
  const age = nowMs - freshest.measuredAtMs
  if (age < 0 || (!allowStale && age >= SPEND_CACHE_TTL_MS)) {
    return undefined
  }
  return freshest
}

function claudeModel(): string | undefined {
  try {
    const raw = readFileSync(claudeSettingsPath(), 'utf8')
    const settings = JSON.parse(raw) as { model?: unknown | undefined }
    if (typeof settings.model === 'string' && settings.model.length > 0) {
      return shortModelName(settings.model)
    }
  } catch {
    // No settings file or no model key: the stdin payload's model is the
    // fallback, handled by the caller.
  }
  return undefined
}

export function statuslineNodeExecutable(executable: string): string {
  const name = path.basename(executable).toLowerCase()
  return name === 'node' || name === 'node.exe' ? executable : 'node'
}

async function refreshSnapshot(
  windowFromMs: number,
): Promise<SpendSnapshot | undefined> {
  try {
    spawnSync(
      statuslineNodeExecutable(process.execPath),
      [
        path.join(
          KEEL_CACHE_DIR,
          '..',
          '..',
          'scripts',
          'keel',
          'spend-statusline.mts',
        ),
        '--measure',
      ],
      { stdio: 'ignore', timeout: 5000 },
    )
  } catch {
    // A measure failure is "nothing refreshed", never a thrown render.
  }
  return readSnapshot(windowFromMs, Date.now())
}

async function existingSpendReportPath(): Promise<string | undefined> {
  try {
    const target = spendReportPath()
    await access(target)
    return target
  } catch {
    return undefined
  }
}

export async function main(): Promise<number> {
  try {
    const session = parseStatuslineSession(await readStatuslinePayload())
    const model = session.model ?? claudeModel()
    const terminal = statuslineTerminal(process.env, {
      columns: process.stdout.columns,
    })
    const budget = readNativeStatuslineBudget()
    const now = new Date()
    let nowMs = now.getTime()
    const windowFromMs = monthStartMs(now)
    let snapshot = await readSnapshot(windowFromMs, nowMs)
    if (snapshot === undefined && budget) {
      snapshot = await refreshSnapshot(windowFromMs)
      nowMs = Date.now()
    }
    snapshot ??= await readSnapshot(windowFromMs, nowMs, true)
    const reportPath = await existingSpendReportPath()
    writeStatusline(
      formatSpendStatusline({
        availabilityTable: readAvailabilityTable(),
        budget,
        ...terminal,
        model,
        session,
        nowMs,
        offload: snapshot === undefined ? [] : snapshotProviderSpends(snapshot),
        reportPath,
        snapshot,
      }),
    )
  } catch {
    // Chrome must stay quiet.
    if (process.argv.includes('--json')) {
      writeStatusline('')
    }
  }
  return 0
}

const SCRIPT_META = {
  describe: 'Render the cached spend statusline.',
  help: 'Usage: node scripts/vowen/spend-statusline-render-entry.mts [--json]\n--json emits the rendered line as JSON.',
  json: 'native',
} as const

if (import.meta.main) {
  runMainMinimal(main, SCRIPT_META)
}

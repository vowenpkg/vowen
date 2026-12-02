#!/usr/bin/env node
/**
 * @file Dispatch, watch, and deduplicate GitHub Actions workflow runs.
 */

import { spawnSync } from 'node:child_process'
import process from 'node:process'

import {
  isMainModule,
  runMain,
} from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'
import { readFlagValue } from '../../packages/check/codify/shared.mts'

export const scriptMeta: ScriptMeta = {
  describe: 'Dispatch, watch, and deduplicate GitHub Actions workflow runs',
  help: 'Usage: node scripts/github/workflows.mts --workflow <file> [--ref <branch>] [--watch] [--dedupe] [--dry-run] [--json]',
  json: 'native',
  intents: ['dispatch github workflow', 'watch workflow run', 'deduplicate workflow runs'],
  replaces: ['gh workflow run'],
}

export function main(argv = process.argv.slice(2)): number {
  const dryRun = argv.includes('--dry-run')
  const json = argv.includes('--json')
  const watch = argv.includes('--watch')
  const dedupe = argv.includes('--dedupe')
  const workflow = readFlagValue(argv, '--workflow')
  const ref = readFlagValue(argv, '--ref') ?? 'main'

  if (!workflow) {
    if (json) {
      console.log(JSON.stringify({ ok: false, error: 'Missing --workflow <file>' }))
    } else {
      console.error(scriptMeta.help)
    }
    return 1
  }

  if (dryRun) {
    if (json) {
      console.log(
        JSON.stringify({
          ok: true,
          dryRun: true,
          workflow,
          ref,
          watch,
          dedupe,
        }),
      )
    } else {
      console.log(`DRY RUN: would dispatch ${workflow} on ref ${ref} (watch=${watch}, dedupe=${dedupe})`)
    }
    return 0
  }

  if (dedupe) {
    const active = spawnSync(
      'gh',
      ['run', 'list', '--workflow', workflow, '--branch', ref, '--status', 'in_progress', '--json', 'databaseId'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    if (active.status === 0 && active.stdout) {
      const runs = JSON.parse(active.stdout) as Array<{ databaseId?: number }>
      for (const run of runs) {
        if (run.databaseId) {
          spawnSync('gh', ['run', 'cancel', String(run.databaseId)], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        }
      }
    }
  }

  const dispatch = spawnSync(
    'gh',
    ['workflow', 'run', workflow, '--ref', ref],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const status = dispatch.status ?? 1
  if (status !== 0) {
    if (json) {
      console.log(JSON.stringify({ ok: false, workflow, ref, error: (dispatch.stderr || '').trim() }))
    } else if (dispatch.stderr) {
      process.stderr.write(dispatch.stderr)
    }
    return status
  }

  if (watch) {
    const latest = spawnSync(
      'gh',
      ['run', 'list', '--workflow', workflow, '--branch', ref, '--limit', '1', '--json', 'databaseId'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    if (latest.status === 0 && latest.stdout) {
      const runs = JSON.parse(latest.stdout) as Array<{ databaseId?: number }>
      const runId = runs[0]?.databaseId
      if (runId) {
        spawnSync('gh', ['run', 'watch', String(runId)], {
          encoding: 'utf8',
          stdio: 'inherit',
        })
      }
    }
  }

  if (json) {
    console.log(JSON.stringify({ ok: true, workflow, ref, watch, dedupe }))
  } else {
    console.log(`Dispatched ${workflow} on ${ref}.`)
  }
  return 0
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}

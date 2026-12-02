#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import process from 'node:process'

import { isMainModule, runMain } from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'

export const scriptMeta: ScriptMeta = {
  describe: 'Create or update a private GitHub Gist via gh CLI',
  help: 'Usage: node scripts/github/gist.mts <file> [--id <gist-id>] [--desc "<text>"] [--dry-run] [--json]',
  json: true,
  replaces: ['gh gist create', 'gh gist view'],
}

export function main(argv = process.argv.slice(2)): number {
  const dryRun = argv.includes('--dry-run')
  const json = argv.includes('--json')
  const idIdx = argv.indexOf('--id')
  const gistId = idIdx !== -1 ? argv[idIdx + 1] : undefined
  const descIdx = argv.indexOf('--desc')
  const desc = descIdx !== -1 ? argv[descIdx + 1] : undefined

  const file = argv.find(
    (arg, idx) =>
      !arg.startsWith('-') &&
      (idIdx === -1 || idx !== idIdx + 1) &&
      (descIdx === -1 || idx !== descIdx + 1),
  )
  if (!file) {
    console.error(scriptMeta.help)
    return 1
  }

  const args = gistId
    ? ['gist', 'edit', gistId, file]
    : ['gist', 'create', file, ...(desc ? ['--desc', desc] : [])]

  if (dryRun) {
    if (json) {
      console.log(JSON.stringify({ ok: true, dryRun: true, command: `gh ${args.join(' ')}` }))
    }
    return 0
  }

  const result = spawnSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const status = result.status ?? 1
  if (json) {
    console.log(
      JSON.stringify({
        ok: status === 0,
        status,
        url: (result.stdout || '').trim(),
        error: status === 0 ? undefined : (result.stderr || '').trim(),
      }),
    )
  } else if (result.stdout) {
    process.stdout.write(result.stdout)
  }
  if (status !== 0 && result.stderr && !json) {
    process.stderr.write(result.stderr)
  }
  return status
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}

import { discoverEntryScripts } from '../entry-scripts/discovery.mts'
import { scriptAliasProblems } from '../commands/aliases.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseJsonStrict } from './_shared/utils.mts'
import {
  commandGroupProblems,
  readCommandMetadata,
  repairSurfaceProblems,
} from '../commands/metadata.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function main(): number {
  const pkg = parseJsonStrict<{
    scripts?: Record<string, unknown> | undefined
  }>(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  const problems = commandGroupProblems(
    readCommandMetadata(REPO_ROOT),
    pkg.scripts ?? {},
    {
      entryFiles: discoverEntryScripts({ repoRoot: REPO_ROOT }).map(
        entry => entry.file,
      ),
    },
  )
  problems.push(...repairSurfaceProblems(REPO_ROOT))
  problems.push(...scriptAliasProblems(pkg.scripts ?? {}))
  if (problems.length) {
    throw new Error(
      `Command groups are not wired. Where: package.json. Saw: ${problems.join('; ')}. Fix: run the package-script sync.`,
    )
  }
  return 0
}
const SCRIPT_META: ScriptMeta = {
  describe:
    'checks declared command operations and rejects unregistered repair groups',
  help: 'Usage: pnpm run check',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

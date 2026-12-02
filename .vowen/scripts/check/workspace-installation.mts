import { getScriptArgs } from '../process/script-output.mts'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { assertWorkspaceDependenciesInstalled } from '../lib/workspace-installation.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function main(): void {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: { root: { type: 'string' }, quiet: { type: 'boolean' } },
  })
  assertWorkspaceDependenciesInstalled(
    values.root ? path.resolve(values.root) : REPO_ROOT,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks workspace dependency links before verification',
  help: 'Usage: pnpm run check:workspace-installation [--root <checkout>] [--quiet]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

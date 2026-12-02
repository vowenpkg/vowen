import path from 'node:path'
import process from 'node:process'

import {
  createCoverageBuildArtifact,
  restoreCoverageBuildArtifact,
} from '../build-artifact.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { REPO_ROOT } from '../../paths.mts'

export function main(argv: readonly string[]): ScriptResult {
  const mode = argv[0]
  const location = argv[1]
  if ((mode !== 'create' && mode !== 'restore') || !location) {
    throw new Error(
      'Usage: .vowen/scripts/cover/artifact/cli.mts <create|restore> <directory>.',
    )
  }
  const result =
    mode === 'create'
      ? createCoverageBuildArtifact(REPO_ROOT, path.resolve(location))
      : restoreCoverageBuildArtifact(REPO_ROOT, path.resolve(location))
  if (!result) {
    process.stdout.write('Coverage build artifact sharing is disabled.\n')
  }
  return { data: { mode, enabled: result }, exitCode: 0 }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'creates or restores a verified shared coverage build artifact',
  help: 'Usage: node .vowen/scripts/cover/artifact/cli.mts <create|restore> <directory>',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}

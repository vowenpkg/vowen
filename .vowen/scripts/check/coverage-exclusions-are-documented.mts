import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { findCoverageExclusions } from '../test-support/coverage-exclusions.mts'
import {
  readDeclaredTestCommands,
  resolveCommandCollection,
} from '../test-support/collection.mts'

const logger = getScriptLogger()

export async function main(): Promise<void> {
  const files = new Set<string>()
  for (const command of readDeclaredTestCommands(REPO_ROOT)) {
    if (command.runner !== 'vitest') {
      continue
    }
    const collection = await resolveCommandCollection(REPO_ROOT, command)
    for (const file of collection.collected) {
      files.add(file)
    }
  }
  for (const file of files) {
    for (const finding of findCoverageExclusions(
      readFileSync(path.join(REPO_ROOT, file), 'utf8'),
    )) {
      logger.fail(
        `${file}:${finding.line}: ${finding.kind} needs a nearby // test-exclusion: <specific reason and how to recheck>. Do not skip tests solely because coverage is enabled.`,
      )
      process.exitCode = 1
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'requires reasons for coverage exclusions and expected failures',
  help: 'Usage: node .vowen/scripts/check/coverage-exclusions-are-documented.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

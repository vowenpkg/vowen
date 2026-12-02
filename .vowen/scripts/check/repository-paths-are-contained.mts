import {
  createRepositoryPathCache,
  repositoryContainsTarget,
} from '../../../template/base/universal/.git-hooks/shared/repo-containment.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from './shared/paths.mts'
import { analyzeCrossRepositoryPaths } from '../../../template/base/universal/.git-hooks/shared/cross-repo.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { REPO_ROOT } from '../paths.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function scanRepositorySourceFiles(
  root: string,
  files: readonly string[],
) {
  const cache = createRepositoryPathCache()
  const escapes: Array<{ file: string; line: number; target: string }> = []
  let unproven = 0
  for (const file of files) {
    const absolute = path.resolve(root, file)
    if (!repositoryContainsTarget(root, absolute, cache)) {
      throw new Error(
        `Source input escapes at ${file}. Expected a file inside ${root}. Select a repository-contained source file.`,
      )
    }
    const analysis = analyzeCrossRepositoryPaths(
      readFileSync(absolute, 'utf8'),
      absolute,
      { cache, root },
    )
    for (const hit of analysis.hits) {
      escapes.push({ file, line: hit.lineNumber, target: hit.matched })
    }
    unproven += analysis.unproven.length
  }
  return { __proto__: null, escapes, unproven }
}

export function isRepositorySourceScanFile(file: string): boolean {
  const normalized = normalizePath(file)
  const isTestDirectory = normalized
    .split('/')
    .some(segment => ['__tests__', 'test', 'tests'].includes(segment))
  return !(
    isTestDirectory || /\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(normalized)
  )
}

export async function main(): Promise<number> {
  const requested = getScriptArgs().filter(value => !value.startsWith('-'))
  const files = requested.length
    ? requested
    : (
        await collectTrackedFiles(
          [
            '**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
            '**/package.json',
            '**/pnpm-workspace.yaml',
            '**/Cargo.toml',
            '**/.gitmodules',
            '.gitmodules',
          ],
          { cwd: REPO_ROOT, dot: true },
        )
      ).filter(isRepositorySourceScanFile)
  const result = scanRepositorySourceFiles(REPO_ROOT, files)
  const logger = getScriptLogger()
  for (const hit of result.escapes) {
    logger.error(
      `Repository path escapes at ${hit.file}:${hit.line}: ${hit.target}. Expected repository-contained source. Use pinned local source or an installed dependency.`,
    )
  }
  if (result.unproven) {
    logger.log(
      `Repository path analysis left ${result.unproven} dynamic or unresolved expressions unproven; this is not a containment proof.`,
    )
  }
  return result.escapes.length ? 1 : 0
}
const SCRIPT_META: ScriptMeta = {
  describe: 'Rejects proven repository source path escapes.',
  help: 'Usage: repository-paths-are-contained [files...]',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

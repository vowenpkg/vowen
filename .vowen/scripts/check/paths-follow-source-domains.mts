#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { gitSync } from '../git/exec.mts'
import { inspectPathLayout } from '../naming/path-layout.mts'
import { REPO_ROOT } from '../paths.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function main() {
  const result = gitSync(
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: REPO_ROOT },
  )
  if (result.status !== 0) {
    throw new Error(
      'Path layout inventory failed at the repository. Expected a Git file list. Fix Git access and rerun check:paths.',
    )
  }
  const files = [
    ...new Set(String(result.stdout).split('\0').filter(Boolean)),
  ].filter(file => existsSync(path.resolve(REPO_ROOT, file)))
  const sources = new Map(
    files
      .filter(file => /\/scripts\/(?:vowen|repo)\//u.test('/' + file))
      .filter(file => /\.[cm]?[jt]s$/u.test(file))
      .map(file => [file, readFileSync(path.resolve(REPO_ROOT, file), 'utf8')]),
  )
  const findings = inspectPathLayout(files, sources)
  for (const finding of findings) {
    getScriptLogger().error(
      `Path layout violation at ${finding.file}: ${finding.code}. Expected ${finding.expected}. Move the helper and update its imports.`,
    )
  }
  return { exitCode: findings.length ? 1 : 0, data: { findings } }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Check base paths directories and source domain organization.',
  help: 'Usage: pnpm run check:paths',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}

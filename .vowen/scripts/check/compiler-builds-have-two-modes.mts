import { readFileSync } from 'node:fs'
import path from 'node:path'

import { compilerBuildEntries, hasCompilerBuild } from '../build/compiler.mts'
import type { CompilerBuildManifest } from '../build/compiler.mts'
import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

function debugBuildModeGap(
  scripts: Record<string, unknown>,
  name: string,
): string | undefined {
  const debugName = `${name}:debug`
  if (!Object.hasOwn(scripts, debugName)) {
    return undefined
  }
  const debug = scripts[debugName]
  if (typeof debug !== 'string' || !debug.trim()) {
    return 'Debug development commands must be nonempty.'
  }
  for (const modeName of [name, `${name}:prod`]) {
    const command = scripts[modeName]
    if (typeof command === 'string' && debug.trim() === command.trim()) {
      return 'Debug development commands must select debug extras.'
    }
  }
  return undefined
}

export function compilerBuildModeGaps(
  files: readonly string[],
  manifest: CompilerBuildManifest,
): string[] {
  if (!hasCompilerBuild(files, manifest)) {
    return []
  }
  const scripts = manifest.scripts ?? {}
  const gaps: string[] = []
  const entries = compilerBuildEntries(manifest)
  for (const name of entries.length ? entries : ['build']) {
    const dev = scripts[name]
    const prod = scripts[`${name}:prod`]
    if (
      typeof dev !== 'string' ||
      !dev.trim() ||
      typeof prod !== 'string' ||
      !prod.trim()
    ) {
      gaps.push(
        'Native compilation requires development and production commands.',
      )
    } else if (dev.trim() === prod.trim()) {
      gaps.push(
        'Development and production commands must select distinct modes.',
      )
    }
    const debugGap = debugBuildModeGap(scripts, name)
    if (debugGap) {
      gaps.push(debugGap)
    }
  }
  return gaps
}

export function main(): void {
  const result = gitSync(['ls-files', '-z'], { cwd: REPO_ROOT })
  if (result.status !== 0) {
    throw new Error(
      'Compiler build audit failed. Where: tracked file inventory. Saw a Git failure; wanted a complete inventory. Fix: repair the checkout and retry.',
    )
  }
  const files = String(result.stdout).split('\0').filter(Boolean)
  if (!files.includes('package.json')) {
    return
  }
  const manifest = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
  ) as CompilerBuildManifest
  const gaps = compilerBuildModeGaps(files, manifest)
  if (gaps.length) {
    throw new Error(
      `Compiler build modes are incomplete. Where: package.json scripts. Saw: ${gaps.join(' ')} Wanted: build/build:prod or build:native/build:native:prod. Fix: wire both modes through the repository compiler adapter.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks native compiler development and production command coverage',
  help: 'Usage: pnpm run check --category=paths',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}

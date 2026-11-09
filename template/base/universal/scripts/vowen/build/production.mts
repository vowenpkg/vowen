import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { spawn } from '../process/child-process.mts'

import { gitSync } from '../git/exec.mts'
import { PACKAGE_JSON, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
} from '../process/script-output.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { compilerBuildEntries, hasCompilerBuild } from './compiler.mts'
import type { CompilerBuildManifest } from './compiler.mts'

export function validateProductionBuildModes(
  scripts: Record<string, unknown>,
  entries: readonly string[],
): void {
  for (const entry of entries) {
    const dev = scripts[entry]
    const prod = scripts[`${entry}:prod`]
    if (
      typeof dev === 'string' &&
      typeof prod === 'string' &&
      dev.trim() === prod.trim()
    ) {
      throw new Error(
        `Release compiler mode is ambiguous. Where: package.json scripts. Saw identical ${entry} and ${entry}:prod commands; wanted distinct modes. Fix: pass the production flag in ${entry}:prod.`,
      )
    }
  }
}

export function resolveProductionBuildScripts(
  files: readonly string[],
  manifest: CompilerBuildManifest,
): string[] {
  const scripts = manifest.scripts ?? {}
  const entries = compilerBuildEntries(manifest)
  const compiler = hasCompilerBuild(files, manifest)
  const production = scripts['build:prod']
  const ordinary = scripts['build']
  const root =
    typeof production === 'string' && production.trim()
      ? 'build:prod'
      : typeof ordinary === 'string' &&
          ordinary.trim() &&
          (!compiler || entries.length)
        ? 'build'
        : undefined
  if (!root) {
    throw new Error(
      'Release build is unavailable. Where: package.json scripts. Saw no production build; wanted build:prod for compilers or build for JavaScript. Fix: declare the package production build script.',
    )
  }
  const selected = [root]
  validateProductionBuildModes(
    scripts,
    entries.length ? entries : compiler ? ['build'] : [],
  )
  for (const entry of entries) {
    const name = `${entry}:prod`
    const command = scripts[name]
    if (typeof command !== 'string' || !command.trim()) {
      throw new Error(
        `Release compiler build is unavailable. Where: package.json scripts. Saw no ${name}; wanted a production compiler command. Fix: declare ${name}.`,
      )
    }
    selected.push(name)
  }
  return selected
}

export async function runProductionBuild(): Promise<number> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: { 'dry-run': { type: 'boolean' } },
  })
  const manifest = JSON.parse(
    await readFile(PACKAGE_JSON, 'utf8'),
  ) as CompilerBuildManifest
  const inventory = gitSync(['ls-files', '-z'], { cwd: REPO_ROOT })
  if (inventory.status !== 0) {
    throw new Error(
      'Release compiler inventory failed. Where: tracked files. Saw a Git failure; wanted a complete inventory. Fix: repair the checkout and retry.',
    )
  }
  const scripts = resolveProductionBuildScripts(
    String(inventory.stdout).split('\0'),
    manifest,
  )
  for (const script of scripts) {
    if (values['dry-run']) {
      getScriptLogger().info(`pnpm run ${script}`)
      continue
    }
    const result = await spawn('pnpm', ['run', script], {
      cwd: REPO_ROOT,
      shell: isWin32(),
      stdio: scriptStdio('inherit'),
      throws: false,
    })
    const code = result.code ?? 1
    if (code !== 0) {
      return code
    }
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'runs production compiler builds with a JavaScript build fallback',
  heavyJob: 'build',
  help: 'Usage: node scripts/vowen/build/production.mts [--dry-run] [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(runProductionBuild, SCRIPT_META)
}

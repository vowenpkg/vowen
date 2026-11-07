import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT, TSCONFIG_CHECK_PATH } from '../paths.mts'
import { sharedTypescriptBinTscPath } from '../paths/util.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { runPreparedTypeCheck } from './prepare.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export interface CompilerResult {
  readonly code: number
  readonly output: string
}

export function normalizeCompilerOutput(output: string): string[] {
  return output
    .split(/\r?\n/u)
    .filter(Boolean)
    .map(normalizeCompilerOutputLine)
    .toSorted()
}

export function normalizeCompilerOutputLine(line: string): string {
  const normalized = normalizePath(line).replaceAll(REPO_ROOT, '<repo>')
  return normalizeTsrsLibraryPath(normalizeTypescriptLibraryPath(normalized))
}

export function normalizeTypescriptLibraryPath(line: string): string {
  // Match pnpm's content-addressed TypeScript package and keep only the lib file.
  return line.replace(
    /.*\/node_modules\/@typescript\/typescript-[^/]+\/lib\/(lib(?:\.[^/]+)?\.d\.ts)$/u,
    '<compiler-lib>/$1',
  )
}

export function normalizeTsrsLibraryPath(line: string): string {
  // Match TSRS's platform package and keep the same compiler-owned lib filename.
  return line.replace(
    /.*\/node_modules\/@tsrs\/[^/]+\/(lib(?:\.[^/]+)?\.d\.ts)$/u,
    '<compiler-lib>/$1',
  )
}

export function compilerResultsMatch(
  typescript: CompilerResult,
  tsrs: CompilerResult,
): boolean {
  return (
    typescript.code === tsrs.code &&
    JSON.stringify(normalizeCompilerOutput(typescript.output)) ===
      JSON.stringify(normalizeCompilerOutput(tsrs.output))
  )
}

export function resolveTsrsLauncher(
  repoDir: string,
  options: { readManifest?: (file: string) => string } = {},
): string {
  const { readManifest = (file: string) => readFileSync(file, 'utf8') } =
    options
  const manifestPath = path.join(
    repoDir,
    'node_modules',
    'tsrs',
    'package.json',
  )
  const manifest: unknown = JSON.parse(readManifest(manifestPath))
  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    !('bin' in manifest)
  ) {
    throw new Error(`TSRS package metadata has no bin entry: ${manifestPath}`)
  }
  const bin = manifest.bin
  const launcher =
    typeof bin === 'string'
      ? bin
      : typeof bin === 'object' && bin !== null && 'tsrs' in bin
        ? bin.tsrs
        : undefined
  if (typeof launcher !== 'string' || !launcher) {
    throw new Error(
      `TSRS package metadata has no tsrs launcher: ${manifestPath}`,
    )
  }
  return path.resolve(path.dirname(manifestPath), launcher)
}

export async function runTypeParity(): Promise<number> {
  return await runPreparedTypeCheck({
    repoDir: REPO_ROOT,
    async check() {
      const args = [
        '--noEmit',
        '--listFiles',
        '-p',
        TSCONFIG_CHECK_PATH,
        '--pretty',
        'false',
      ]
      const tsc = await spawn(
        process.execPath,
        [sharedTypescriptBinTscPath('node_modules'), ...args],
        { cwd: REPO_ROOT, stdio: 'pipe', stdioString: true, throws: false },
      )
      const tsrs = await spawn(
        process.execPath,
        [resolveTsrsLauncher(REPO_ROOT), ...args],
        { cwd: REPO_ROOT, stdio: 'pipe', stdioString: true, throws: false },
      )
      const typescript = {
        code: tsc.code,
        output: `${tsc.stdout ?? ''}\n${tsc.stderr ?? ''}`,
      }
      const tsrsResult = {
        code: tsrs.code,
        output: `${tsrs.stdout ?? ''}\n${tsrs.stderr ?? ''}`,
      }
      if (!compilerResultsMatch(typescript, tsrsResult)) {
        process.stderr.write('TypeScript and TSRS diagnostics differ.\n')
        process.stderr.write(
          `TypeScript (${typescript.code}):\n${typescript.output}`,
        )
        process.stderr.write(`TSRS (${tsrsResult.code}):\n${tsrsResult.output}`)
        return 1
      }
      return typescript.code
    },
  })
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'compares TypeScript and TSRS checks with shared host admission',
  heavyJob: 'type',
  help: 'Usage: pnpm run type:parity',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(runTypeParity, SCRIPT_META)
}

import { existsSync } from 'node:fs'
import path from 'node:path'
import { ensureTool, loadToolsConfig } from '../external-tools/manager.mts'
import { defaultLaneCommandRunner } from './native-lanes.mts'
import type { LaneCommandRunner } from './lane-contract.mts'

export interface LlvmCoverageTools {
  clang: string
  clangxx: string
  llvmCov: string
  llvmProfdata: string
  version: string
}

async function verifyLlvmExecutable(
  executable: string,
  config: {
    runner: LaneCommandRunner
    repoRoot: string
    expectedVersion: string
  },
): Promise<void> {
  const { runner, repoRoot, expectedVersion } = config
  if (!existsSync(executable)) {
    throw new Error(
      `LLVM coverage toolchain is incomplete at ${executable}. Restore the intact pinned archive before preparing coverage.`,
    )
  }
  const result = await runner(executable, ['--version'], {
    cwd: repoRoot,
    timeoutMs: 10_000,
  })
  const version = /\bversion\s+(?<version>\d+\.\d+\.\d+)\b/i.exec(result.stdout)
    ?.groups?.['version']
  if (result.exitCode !== 0 || result.timedOut || version !== expectedVersion) {
    throw new Error(
      `LLVM coverage version mismatch at ${executable}: saw ${version ?? 'no version'}, wanted ${expectedVersion}. Restore the pinned toolchain before preparing coverage.`,
    )
  }
}

export async function ensureLlvmCoverageTools(
  repoRoot: string,
  {
    runner = defaultLaneCommandRunner,
  }: { runner?: LaneCommandRunner | undefined } = {},
): Promise<LlvmCoverageTools> {
  const entry = loadToolsConfig({ repoRoot }).tools.get('llvm')
  if (!entry || entry.origin !== 'gh-asset' || !entry.version) {
    throw new Error(
      'LLVM coverage toolchain is missing from the external-tools registry. Configure the pinned official LLVM archive before preparing coverage.',
    )
  }
  const installed = await ensureTool('llvm', { repoRoot })
  if (
    !installed.available ||
    !installed.binPath ||
    !path.isAbsolute(installed.binPath)
  ) {
    throw new Error(
      `LLVM coverage installation failed for ${repoRoot}: ${installed.error ?? 'no absolute compiler path'}. Install the pinned archive for a supported host.`,
    )
  }
  const directory = path.dirname(installed.binPath)
  const extension = path.extname(installed.binPath) === '.exe' ? '.exe' : ''
  const tools: LlvmCoverageTools = {
    clang: installed.binPath,
    clangxx: path.join(directory, `clang++${extension}`),
    llvmCov: path.join(directory, `llvm-cov${extension}`),
    llvmProfdata: path.join(directory, `llvm-profdata${extension}`),
    version: entry.version,
  }
  for (const executable of [
    tools.clang,
    tools.clangxx,
    tools.llvmCov,
    tools.llvmProfdata,
  ]) {
    await verifyLlvmExecutable(executable, {
      runner,
      repoRoot,
      expectedVersion: entry.version,
    })
  }
  return tools
}

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseLlvmCovTotalLinePct } from './vowen-purl-guard.mts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function resolveCargo(): string {
  const homeCargo = path.join(os.homedir(), '.cargo', 'bin', 'cargo')
  return existsSync(homeCargo) ? homeCargo : 'cargo'
}

export function runVpgCoverage(minLines = 99): number {
  const result = spawnSync(
    resolveCargo(),
    [
      'llvm-cov',
      '--manifest-path',
      'packages/vowen-purl-guard/vpg/Cargo.toml',
      '--summary-only',
    ],
    { cwd: ROOT, encoding: 'utf8' },
  )
  if (result.stdout) {
    process.stdout.write(result.stdout)
  }
  if (result.stderr) {
    process.stderr.write(result.stderr)
  }
  if (result.status !== 0) {
    throw new Error(`cargo llvm-cov exited with status ${result.status ?? 1}`)
  }
  const linePct = parseLlvmCovTotalLinePct(result.stdout)
  if (linePct < minLines) {
    throw new Error(
      `vpg line coverage ${linePct}% is below minimum ${minLines}%`,
    )
  }
  return linePct
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runVpgCoverage()
}

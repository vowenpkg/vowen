import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export interface NativeScanRule {
  readonly id: string
  readonly caseInsensitive?: boolean
  readonly needles: readonly string[]
}

const BIN_NAME = process.platform === 'win32' ? 'vowen-scan.exe' : 'vowen-scan'
const MIN_FILES_FOR_NATIVE_SCAN = 16

export function resolveVowenScanBin(rootDir: string): string | undefined {
  const envBin = process.env['VOWEN_SCAN_BIN']?.trim()
  if (envBin && existsSync(envBin)) {
    return envBin
  }
  const candidates = [
    path.join(rootDir, 'packages', 'check', 'native', 'target', 'release', BIN_NAME),
    path.join(rootDir, '.cache', 'vowen', BIN_NAME),
  ]
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return undefined
}

export function runVowenScanPrefilter(
  rootDir: string,
  rules: readonly NativeScanRule[],
  relFiles: readonly string[],
): Map<string, Set<string>> | undefined {
  if (relFiles.length < MIN_FILES_FOR_NATIVE_SCAN || rules.length === 0) {
    return undefined
  }
  const bin = resolveVowenScanBin(rootDir)
  if (!bin) {
    return undefined
  }
  const lines: string[] = []
  for (let i = 0, { length } = rules; i < length; i += 1) {
    const rule = rules[i]!
    if (rule.needles.length === 0) {
      continue
    }
    const ci = rule.caseInsensitive ? '1' : '0'
    lines.push(`RULE\t${rule.id}\t${ci}\t${rule.needles.join('\t')}`)
  }
  if (lines.length === 0) {
    return undefined
  }
  for (let i = 0, { length } = relFiles; i < length; i += 1) {
    lines.push(`FILE\t${relFiles[i]!}`)
  }
  const res = spawnSync(bin, [rootDir], {
    input: `${lines.join('\n')}\n`,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  })
  if (res.error || res.status !== 0 || typeof res.stdout !== 'string') {
    return undefined
  }
  const hits = new Map<string, Set<string>>()
  const outLines = res.stdout.split('\n')
  for (let i = 0, { length } = outLines; i < length; i += 1) {
    const line = outLines[i]!
    if (!line) {
      continue
    }
    const tab = line.indexOf('\t')
    if (tab <= 0) {
      continue
    }
    const ruleId = line.slice(0, tab)
    const relPath = line.slice(tab + 1)
    let set = hits.get(ruleId)
    if (!set) {
      set = new Set<string>()
      hits.set(ruleId, set)
    }
    set.add(relPath)
  }
  return hits
}

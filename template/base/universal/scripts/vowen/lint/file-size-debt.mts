import { readFileSync } from 'node:fs'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import {
  FILE_SIZE_RULE_DISABLED_PREFIXES,
  HARD_FILE_LINE_LIMIT,
  SOFT_FILE_LINE_LIMIT,
} from '../constants/tech-debt.mts'
import { parseLockstepMirrorMarker } from '../../../.config/vowen/oxlint-plugin/lib/comment-markers.mts'

export function isFileSizeRuleEnabled(file: string): boolean {
  const normalized = normalizePath(file)
  return !FILE_SIZE_RULE_DISABLED_PREFIXES.some(prefix =>
    normalized.startsWith(prefix),
  )
}

export interface SoftFileSizeFinding {
  readonly file: string
  readonly lines: number
}

export function collectSoftFileSizeFindings(
  files: readonly string[],
): SoftFileSizeFinding[] {
  const seen = new Set<string>()
  const findings: SoftFileSizeFinding[] = []
  for (const file of files) {
    const normalized = normalizePath(file)
    if (seen.has(normalized) || !isFileSizeRuleEnabled(normalized)) {
      continue
    }
    seen.add(normalized)
    const source = readFileSync(file, 'utf8')
    if (parseLockstepMirrorMarker(source)) {
      continue
    }
    const lines = countLines(source)
    if (lines > SOFT_FILE_LINE_LIMIT && lines <= HARD_FILE_LINE_LIMIT) {
      findings.push({ file: normalized, lines })
    }
  }
  return findings
}

export function countLines(content: string): number {
  if (content.length === 0) {
    return 0
  }
  let lines = 0
  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) === 10) {
      lines += 1
    }
  }
  if (content.charCodeAt(content.length - 1) !== 10) {
    lines += 1
  }
  return lines
}

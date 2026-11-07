/**
 * Scanning-vulns engine CLI — the deterministic collate/score/render half of
 * the skill, callable from SKILL.md after each Workflow returns. The review +
 * confidence-scoring agents stay prose; this owns the math + the two output
 * files so counts and line-handling can't be fabricated or drift by hand.
 *
 * Subcommands:
 * collate  --from <raw-findings.json> --target <dir> [--out-json <f>]
 * drop-empty + light-dedupe + assign F-NNN ids in (severity, file, line)
 * order. Writes the interim findings[] JSON so the scoring agents read a
 * stable id set, and prints the deduped count.
 *
 * Finalize --from <scored-findings.json> --target <dir>
 * apply per-id scores, re-sort + re-id by (confidence, severity, file,
 * line), build VULN-FINDINGS.json with the computed summary, render
 * VULN-FINDINGS.md, write BOTH under <target-dir>, print the hand-back
 * summary. --no-score-applied skips the score merge (the --no-score path)
 * and just envelopes + renders.
 *
 * Input is always read from a --from <file> (never stdin/heredoc). Output files
 * are confined under <target-dir>.
 *
 * Usage examples: node scripts/vowen/scanning-vulns/cli.mts collate --from
 * /tmp/raw.json --target ./pkg node scripts/vowen/scanning-vulns/cli.mts
 * finalize --from /tmp/scored.json --target ./pkg.
 */

import { getScriptArgs, writeScriptStdout } from '../process/script-output.mts'
import path from 'node:path'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getScriptLogger } from '../process/script-output.mts'

import {
  applyScores,
  assignIds,
  buildEnvelope,
  dropEmpty,
  lightDedupe,
  renderMarkdown,
  summarizeHandback,
} from './lib/collate.mts'
import type { Finding, Score } from './lib/collate.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

function optValue(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  return i !== -1 ? argv[i + 1] : undefined
}

// An output file must stay inside the target tree (the skill's "stay in
// <target-dir>" constraint) — reject a name that resolves outside it.
function confineUnderTarget(targetDir: string, name: string): string {
  const target = path.resolve(targetDir)
  const out = path.resolve(target, name)
  const rel = path.relative(target, out)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `output path escapes the target tree: ${name} resolves outside ${targetDir}. Pass a name inside the target.`,
    )
  }
  return out
}

function atomicWrite(target: string, data: string): void {
  mkdirSync(path.dirname(target), { recursive: true })
  const tmp = `${target}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, target)
}

function readFindings(fromPath: string | undefined): Finding[] {
  if (!fromPath) {
    throw new Error(
      'no --from <file> given. The findings JSON must be read from a file (never stdin); write the collected agent results to a scratch file and pass --from <that-file>.',
    )
  }
  const parsed: unknown = JSON.parse(readFileSync(fromPath, 'utf8'))
  // Accept either a bare findings[] or a { findings: [...] } envelope.
  if (Array.isArray(parsed)) {
    return parsed as Finding[]
  }
  if (parsed !== null && typeof parsed === 'object' && 'findings' in parsed) {
    const f = (parsed as { findings?: unknown | undefined }).findings
    if (Array.isArray(f)) {
      return f as Finding[]
    }
  }
  throw new Error(
    `${fromPath} is neither a findings[] array nor a { findings: [...] } envelope. Write the collected FINDINGS_SCHEMA results as a JSON array.`,
  )
}

export function cmdCollate(argv: readonly string[]): number {
  const target = optValue(argv, '--target')
  if (!target) {
    logger.fail('collate: --target <dir> is required')
    return 1
  }
  const raw = readFindings(optValue(argv, '--from'))
  const deduped = lightDedupe(dropEmpty(raw))
  const withIds = assignIds(deduped.findings)
  const outPath =
    optValue(argv, '--out-json') ??
    confineUnderTarget(target, '.vuln-collated.json')
  atomicWrite(
    outPath,
    stringifyWithFormatting({ findings: withIds }, getDefaultFormatting()),
  )
  logger.info(
    `collated ${withIds.length} finding(s) (${deduped.duplicates} duplicate(s) merged) → ${outPath}`,
  )
  return 0
}

interface ScoredEnvelopeSidecars {
  readonly focusAreas: string[]
  readonly scores: Score[] | undefined
  readonly sourceFileCount: number
}

// Read the fields that ride ALONGSIDE `findings` in a scored-findings file:
// the per-id scores, the focus-area labels, and the scanned source count. A
// bare findings[] array carries none of them, so each field defaults.
function readEnvelopeSidecars(parsed: unknown): ScoredEnvelopeSidecars {
  if (parsed === null || typeof parsed !== 'object') {
    return { focusAreas: [], scores: undefined, sourceFileCount: 0 }
  }
  const envelope = parsed as {
    focus_areas?: unknown | undefined
    scores?: unknown | undefined
    source_file_count?: unknown | undefined
  }
  return {
    focusAreas: (envelope.focus_areas as string[] | undefined) ?? [],
    scores: envelope.scores as Score[] | undefined,
    sourceFileCount: Number(envelope.source_file_count) || 0,
  }
}

export function cmdFinalize(argv: readonly string[]): number {
  const target = optValue(argv, '--target')
  if (!target) {
    logger.fail('finalize: --target <dir> is required')
    return 1
  }
  const fromPath = optValue(argv, '--from')
  const parsed: unknown = JSON.parse(readFileSync(fromPath!, 'utf8'))
  const findings = readFindings(fromPath)
  const { focusAreas, scores, sourceFileCount } = readEnvelopeSidecars(parsed)
  const scannedAt = optValue(argv, '--scanned-at') ?? '(unknown)'

  const scored =
    argv.includes('--no-score-applied') || !scores
      ? assignIds(findings)
      : applyScores(findings, scores)
  const env = buildEnvelope({
    findings: scored,
    focusAreas,
    scannedAt,
    target,
  })
  atomicWrite(
    confineUnderTarget(target, 'VULN-FINDINGS.json'),
    `${JSON.stringify(env, undefined, 2)}\n`,
  )
  atomicWrite(
    confineUnderTarget(target, 'VULN-FINDINGS.md'),
    renderMarkdown(env),
  )
  writeScriptStdout(`${summarizeHandback(env, sourceFileCount)}\n`)
  return 0
}

export function main(argv: readonly string[]): number {
  const sub = argv[0]
  const rest = argv.slice(1)
  try {
    if (sub === 'collate') {
      return cmdCollate(rest)
    }
    if (sub === 'finalize') {
      return cmdFinalize(rest)
    }
    logger.fail(
      `unknown subcommand ${sub ?? '(none)'}. Use \`collate\` or \`finalize\`.`,
    )
    return 1
  } catch (e) {
    logger.fail(`scanning-vulns engine failed: ${errorMessage(e)}`)
    return 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'collates, scores, and renders scanning-vulns findings into VULN-FINDINGS.json + .md',
  help: `Usage: node scripts/vowen/scanning-vulns/cli.mts <collate|finalize> [flags]

  collate:
    --from <raw-findings.json>  the raw findings to collate
    --target <dir>              the scanned tree; outputs are confined under it
    --out-json <file>           override the interim findings output path
  finalize:
    --from <scored-findings.json>  the scored findings to finalize
    --target <dir>                 the scanned tree; outputs are confined under it
    --scanned-at <iso>             stamp the envelope's scan time
    --no-score-applied             skip the score merge; envelope + render only`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}

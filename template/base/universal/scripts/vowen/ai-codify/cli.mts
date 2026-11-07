#!/usr/bin/env node
/**
 * @file AI-assisted codification step — the authoring engine the
 *   codifying-disciplines skill routes its generation phase through (sibling of
 *   scripts/vowen/ai-lint-fix.mts). Given a single codification gap (a
 *   discipline that exists in prose/convention/memory but is NOT enforced by
 *   code) and the surface it should land on, this spawns a tier-matched headless
 *   agent to AUTHOR that surface — a hook, a lint rule, a check, or (delegated)
 *   the CLAUDE.md bullet + agents.md doc — with its mandatory test, then
 *   verifies the result.
 *   Why a script and not just a Workflow agent: the skill's Workflow PROPOSES
 *   the codification (scan → dedup → rank → diff sketch). This script is the
 *   APPLY engine for one chosen gap — it pins model + effort to the surface
 *   token-spend rule, enforces the four-flag programmatic-Claude lockdown via
 *   AI_PROFILE, and runs the surface's own verifier (the new hook's tests, the
 *   new check, the lint plugin load) at the SCRIPT level the way ai-lint-fix
 *   re-runs lint — "give the agent a way to verify its work," done by the
 *   orchestrator since the agent subprocess shouldn't grade itself.
 *   Surfaces + tiers live in ./ai-codify/codify-guidance.mts. The `agents-doc`
 *   surface is delegated to scripts/vowen/codify-rule.mts (which owns the
 *   CLAUDE.md byte budget) rather than authored here.
 *   Usage:
 *   node scripts/vowen/ai-codify/cli.mts\
 *   --surface hook-guard\
 *   --discipline "<one-line statement of the rule>"\
 *   --incident "<the motivating case, generic — no dates/SHAs>"\
 *   [--memory <path/to/memory.md>] [--name <kebab-name>] [--no-ai] [--apply]
 *   Default is a DRY RUN (prints the resolved tier + prompt, authors nothing);
 *   `--apply` performs the authoring spawn + verification. Skipped silently when
 *   the claude CLI isn't on PATH or `--no-ai` / `SKIP_AI_CODIFY=1` is set.
 */

import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import { AI_PROFILE } from '@fleet/lib-stable/ai/profiles'
import { discoverAiAgents } from '@fleet/lib-stable/ai/discover'
import { spawnAiAgent } from '@fleet/lib-stable/ai/spawn'
import { getScriptLogger } from '../process/script-output.mts'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from '../paths.mts'
import {
  CODIFY_SURFACES,
  SURFACE_GUIDANCE,
  tierFor,
} from './codify-guidance.mts'

import type { CodifySurface } from './codify-guidance.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

export interface CodifyGapArgs {
  apply: boolean
  discipline: string
  incident: string
  memory: string | undefined
  name: string | undefined
  noAi: boolean
  surface: CodifySurface
}

function isCodifySurface(value: string): value is CodifySurface {
  return CODIFY_SURFACES.has(value as CodifySurface)
}

// The spread copies CODIFY_SURFACES into a fresh array, no shared mutation;
// .toSorted() would trip keel/no-runtime-features-below-engine-floor in
// cascaded Node-18 repos.
function formatCodifySurfaceChoices(): string {
  // oxlint-disable-next-line unicorn/no-array-sort -- the spread copies
  return [...CODIFY_SURFACES].sort().join(', ')
}

/**
 * Flags as scanned off argv, before the required-flag checks run.
 */
interface CodifyFlagScan {
  apply: boolean
  discipline: string
  incident: string
  memory: string | undefined
  name: string | undefined
  noAi: boolean
  surface: CodifySurface | undefined
}

const CODIFY_VALUE_FLAGS = new Set([
  '--discipline',
  '--incident',
  '--memory',
  '--name',
  '--surface',
])

function readCodifySurfaceFlag(value: string): CodifySurface {
  if (!isCodifySurface(value)) {
    throw new Error(
      `--surface must be one of ${formatCodifySurfaceChoices()}; saw "${value}". Fix: pass the surface codifying-disciplines chose for this gap.`,
    )
  }
  return value
}

function storeCodifyValueFlag(
  scan: CodifyFlagScan,
  flag: string,
  value: string,
): void {
  if (flag === '--surface') {
    scan.surface = readCodifySurfaceFlag(value)
  } else if (flag === '--discipline') {
    scan.discipline = value
  } else if (flag === '--incident') {
    scan.incident = value
  } else if (flag === '--memory') {
    scan.memory = value
  } else {
    scan.name = value
  }
}

function scanCodifyFlags(argv: readonly string[]): CodifyFlagScan {
  const scan: CodifyFlagScan = {
    apply: false,
    discipline: '',
    incident: '',
    memory: undefined,
    name: undefined,
    noAi: false,
    surface: undefined,
  }
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--apply') {
      scan.apply = true
    } else if (arg === '--no-ai') {
      scan.noAi = true
    } else if (CODIFY_VALUE_FLAGS.has(arg)) {
      storeCodifyValueFlag(scan, arg, argv[i + 1] ?? '')
      i += 1
    }
  }
  return scan
}

function requireCodifySurface(
  surface: CodifySurface | undefined,
): CodifySurface {
  if (!surface) {
    throw new Error(
      '--surface is required (one of ' +
        `${formatCodifySurfaceChoices()}). Where: ai-codify CLI args. Fix: pass --surface <surface>.`,
    )
  }
  return surface
}

function requireCodifyDiscipline(discipline: string): string {
  if (!discipline.trim()) {
    throw new Error(
      '--discipline is required: a one-line statement of the rule to enforce. Where: ai-codify CLI args. Fix: pass --discipline "<rule>".',
    )
  }
  return discipline
}

export function parseArgs(argv: readonly string[]): CodifyGapArgs {
  const scan = scanCodifyFlags(argv)
  const surface = requireCodifySurface(scan.surface)
  const discipline = requireCodifyDiscipline(scan.discipline)
  return {
    apply: scan.apply,
    discipline,
    incident: scan.incident,
    memory: scan.memory,
    name: scan.name,
    noAi: scan.noAi,
    surface,
  }
}

/**
 * Build the authoring prompt for a surface. Combines the discipline + incident
 * the skill passes in with the per-surface conventions from codify-guidance,
 * the memory file's content when one is named (the agent's source-of-truth
 * context), and an explicit verify-before-stop instruction.
 */
export function buildCodifyPrompt(args: CodifyGapArgs): string {
  const guidance = SURFACE_GUIDANCE[args.surface]
  const sections: string[] = []
  sections.push(
    'You are authoring a code enforcer for a keel discipline that currently',
    'lives only in prose / convention / memory. Make it law: lay down the',
    'surface below so the discipline is enforced by code, with its mandatory',
    'test, matching the keel conventions exactly.',
    '',
    `<discipline>${args.discipline}</discipline>`,
  )
  if (args.incident.trim()) {
    sections.push(`<motivating-incident>${args.incident}</motivating-incident>`)
  }
  if (args.name) {
    sections.push(`<suggested-name>${args.name}</suggested-name>`)
  }
  if (args.memory && existsSync(args.memory)) {
    let memoryText = ''
    try {
      memoryText = readFileSync(args.memory, 'utf8')
    } catch {
      memoryText = ''
    }
    if (memoryText) {
      sections.push(
        '<memory description="The recorded lesson — your source-of-truth context for what to enforce and why.">',
        memoryText,
        '</memory>',
      )
    }
  }
  sections.push(
    `<surface name="${args.surface}">`,
    guidance,
    '</surface>',
    '',
    '<verify-before-stop>',
    "Before you finish: run the surface's own check. For a hook, run its",
    'vitest test via `pnpm test test/repo/{unit,integration}/hooks/<name>.test.mts`',
    'and confirm it passes both arms. For a check, run',
    '`node scripts/vowen/check/<name>.mts` and confirm it exits 0 on a clean',
    'tree (plus its vitest test if it has one). For a lint rule, run its vitest',
    'test via `pnpm test test/repo/{unit,integration}/lint-rules/<id>.test.mts`',
    'and the plugin-load check. Do not declare done on an unverified surface.',
    '</verify-before-stop>',
  )
  return sections.join('\n')
}

/**
 * Author the `agents-doc` surface by shelling out to codify-rule.mts rather
 * than spawning our own agent — that script owns the CLAUDE.md byte budget +
 * defer-to-docs split. Requires a memory file, its source-of-truth input.
 */
export async function delegateToCodifyRule(
  args: CodifyGapArgs,
): Promise<{ exitCode: number }> {
  if (!args.memory) {
    logger.warn(
      'agents-doc surface requires --memory (codify-rule.mts resolves the bullet + doc from the memory file). Skipping.',
    )
    return { exitCode: 1 }
  }
  const ruleArgs = ['scripts/vowen/codify-rule.mts', '--memory', args.memory]
  if (args.apply) {
    ruleArgs.push('--apply')
  }
  const r = await spawn(process.execPath, ruleArgs, {
    cwd: REPO_ROOT,
    stdio: scriptStdio('inherit'),
  })
  return { exitCode: r.code ?? 1 }
}

export async function hasClaudeCli(cwd: string): Promise<boolean> {
  const discovered = await discoverAiAgents({ repoRoot: cwd })
  return 'claude' in discovered
}

export async function main(): Promise<void> {
  const args = parseArgs(getScriptArgs())
  if (args.noAi || getEnvValue('SKIP_AI_CODIFY') === '1') {
    return
  }

  // The doc surface is a different engine — route it before the tier/spawn
  // path so codify-rule.mts owns the CLAUDE.md budget end-to-end.
  if (args.surface === 'agents-doc') {
    const { exitCode } = await delegateToCodifyRule(args)
    if (exitCode !== 0) {
      process.exitCode = exitCode
    }
    return
  }

  const { effort, model, tier } = tierFor(args.surface)
  const prompt = buildCodifyPrompt(args)

  if (!args.apply) {
    logger.log(
      `ai-codify DRY RUN — surface=${args.surface} tier=${tier} model=${model} effort=${effort}`,
    )
    logger.log('Prompt that WOULD be sent (pass --apply to author):')
    logger.log(prompt)
    return
  }

  if (!(await hasClaudeCli(REPO_ROOT))) {
    logger.warn(
      `Skipping ai-codify (claude CLI not on PATH). Surface ${args.surface} was not authored.`,
    )
    return
  }

  logger.log(`ai-codify authoring ${args.surface} (${tier}/${effort})…`)
  // AI_PROFILE.full: authoring a new hook/lint-rule/check is multi-file (Write
  // + Edit) AND must run the surface's own verifier (Bash: node/pnpm — the
  // profile's allowlist), so the agent can self-verify before stopping. The
  // four lockdown flags ride in via the profile spread per the
  // programmatic-Claude rule; spawnAiAgent adds --no-session-persistence + the
  // 529-overload retry.
  const result = await spawnAiAgent({
    ...AI_PROFILE.full,
    cwd: REPO_ROOT,
    effort,
    model,
    prompt,
    timeoutMs: 15 * 60 * 1000,
  })
  if (result.exitCode !== 0) {
    logger.warn(
      `ai-codify agent exited ${result.exitCode} for surface ${args.surface}: ${result.stderr.slice(0, 300)}`,
    )
    process.exitCode = 1
    return
  }
  logger.log(
    `ai-codify authored ${args.surface} in ${(result.durationMs / 1000).toFixed(0)}s (${result.attempts} attempt(s)). Review the diff, then cascade + run the surface's test.`,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'spawn a tier-matched AI agent to author one codification surface (hook, lint rule, check, or doc) with its test',
  help: `Usage: node scripts/vowen/ai-codify/cli.mts --surface <surface> --discipline "<rule>" [flags]

  --surface <surface>    the surface to author (required; from codify-guidance.mts)
  --discipline "<rule>"  one-line statement of the rule to enforce (required)
  --incident "<case>"    the motivating case, generic — no dates/SHAs
  --memory <path>        memory file the agent uses as source-of-truth context
  --name <kebab-name>    suggested name for the authored surface
  --apply                perform the authoring spawn + verification (default: dry run)
  --no-ai                skip entirely (also honored via SKIP_AI_CODIFY=1)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

#!/usr/bin/env node
// max-file-lines: router-table: curated task metadata and intent routing
/**
 * @file Compact CLI-only Action Registry (`data/actions-registry.generated.json`)
 *   and deterministic intent router (`route.mts`) unifying `scripts/`,
 *   `.vowen/scripts/`, `packages/check/codify/`, and root `package.json`
 *   scripts.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { buildScriptCatalog, isCatalogCurrent } from './catalog.mts'
import type { ScriptCatalog } from './catalog.mts'
import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readFlagValue } from './shared.mts'

export interface ActionEntry {
  id: string
  kind: 'cli' | 'script' | 'task'
  command: string
  describe: string
  help?: string
  json?: boolean | string
  intents?: string[]
  replaces?: string[]
  mutates?: boolean
  supportsDryRun?: boolean
}

export interface ActionRedirect {
  pattern: string
  actionId: string
  command: string
  describe: string
}

export interface ActionsRegistry {
  schemaVersion: 1
  actionCount: number
  actions: ActionEntry[]
  redirects: ActionRedirect[]
}

const CURATED_TASK_META: Record<
  string,
  { describe: string; intents: string[] }
> = {
  build: {
    describe: 'Build all repository distribution bundles',
    intents: ['build project', 'build dist'],
  },
  'build:code-is-law': {
    describe: 'Build standalone code-is-law hook and check bundles',
    intents: ['build code-is-law bundles', 'build codify bundles'],
  },
  'build:code-is-law:check': {
    describe: 'Verify standalone code-is-law bundles are up to date',
    intents: ['check code-is-law bundles', 'verify codify bundles'],
  },
  'check:code-as-law': {
    describe: 'Alias for running all unified code-is-law checks',
    intents: ['check code-as-law'],
  },
  'check:code-is-law': {
    describe: 'Alias for running all unified code-is-law checks',
    intents: ['check code-is-law'],
  },
  'fix:code-as-law': {
    describe: 'Alias for running all safe mechanical code-is-law autofixers',
    intents: ['fix code-as-law'],
  },
  'fix:code-is-law': {
    describe: 'Alias for running all safe mechanical code-is-law autofixers',
    intents: ['fix code-is-law'],
  },
  'check:codify': {
    describe: 'Run all unified code-is-law checks',
    intents: [
      'check all code-is-law rules',
      'check code-is-law',
      'check codify',
      'codify',
    ],
  },
  cover: {
    describe: 'Run unit tests with coverage report',
    intents: [
      'run full test suite with coverage',
      'run coverage report',
      'coverage report',
      'test coverage',
    ],
  },
  'fix:codify': {
    describe: 'Run all safe mechanical code-is-law autofixers',
    intents: ['fix all code-is-law rules', 'fix codify'],
  },
  lint: {
    describe: 'Run repository linters (images, SVGs, dogfood lint)',
    intents: ['run lint', 'lint repo'],
  },
  'lint:fix': {
    describe:
      'Autofix lint, formatting, image, and SVG issues deterministically',
    intents: ['autofix lint and formatting', 'fix lint', 'lint fix'],
  },
  'publish:npm': {
    describe: 'Publish npm package via release workflow',
    intents: ['publish npm package', 'npm publish'],
  },
  test: {
    describe: 'Run repository unit and integration test suites',
    intents: ['check why tests are failing', 'run tests', 'run unit tests'],
  },
}

export const DEFAULT_ACTIONS_REGISTRY = 'data/actions-registry.generated.json'

export function buildActionsRegistry(
  rootDir = REPO_ROOT,
  catalog?: ScriptCatalog,
): ActionsRegistry {
  const cat = catalog ?? buildScriptCatalog(rootDir)
  const actions: ActionEntry[] = []
  const redirects: ActionRedirect[] = []

  for (const entry of cat.scripts) {
    if (!entry.isCli) {
      continue
    }
    const command = `node ${entry.path}`
    actions.push({
      id: entry.path,
      kind: 'cli',
      command,
      describe: entry.describe,
      ...(entry.help ? { help: entry.help } : {}),
      ...(entry.json !== undefined ? { json: entry.json } : {}),
      ...(entry.intents?.length ? { intents: entry.intents } : {}),
      ...(entry.replaces?.length ? { replaces: entry.replaces } : {}),
    })
    if (entry.replaces?.length) {
      for (const pattern of entry.replaces) {
        redirects.push({
          pattern,
          actionId: entry.path,
          command,
          describe: entry.describe,
        })
      }
    }
  }

  const seenScripts = new Set(actions.map(a => a.id))
  if (!seenScripts.has('.vowen/scripts/github/pr/run.mts')) {
    const prEntry = cat.scripts.find(
      entry => entry.path === '.vowen/scripts/github/pr/run.mts',
    )
    const prDescribe =
      prEntry?.describe || 'Open, update, and manage GitHub pull requests'
    const prReplaces = prEntry?.replaces ?? ['gh pr create', 'gh pr edit']
    actions.push({
      id: '.vowen/scripts/github/pr/run.mts',
      kind: 'script',
      command: 'node .vowen/scripts/github/pr/run.mts',
      describe: prDescribe,
      intents: prEntry?.intents ?? [
        'open pull request',
        'create pull request',
        'open pr',
        'create pr',
        'ship pr',
      ],
      replaces: prReplaces,
    })
    for (const pattern of prReplaces) {
      redirects.push({
        pattern,
        actionId: '.vowen/scripts/github/pr/run.mts',
        command: 'node .vowen/scripts/github/pr/run.mts',
        describe: prDescribe,
      })
    }
  }

  const seenTasks = new Set<string>()
  if (hasRepoFile(rootDir, 'package.json')) {
    const pkg = readJsonCached(rootDir, 'package.json') as {
      scripts?: Record<string, string>
    }
    for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
      seenTasks.add(name)
      const curated = CURATED_TASK_META[name]
      actions.push({
        id: `pnpm:${name}`,
        kind: 'task',
        command: `pnpm run ${name}`,
        describe: curated?.describe ?? String(script),
        ...(curated?.intents ? { intents: curated.intents } : {}),
        ...(/^(?:fix|lint:fix|publish|release|clean)/u.test(name)
          ? { mutates: true }
          : {}),
      })
    }
  }

  for (const taskName of cat.tasks) {
    if (seenTasks.has(taskName)) {
      continue
    }
    const curated = CURATED_TASK_META[taskName]
    actions.push({
      id: `pnpm:${taskName}`,
      kind: 'task',
      command: `pnpm run ${taskName}`,
      describe: curated?.describe ?? `pnpm run ${taskName}`,
      ...(curated?.intents ? { intents: curated.intents } : {}),
      ...(/^(?:fix|lint:fix|publish|release|clean)/u.test(taskName)
        ? { mutates: true }
        : {}),
    })
  }

  const sortedActions = actions.toSorted((a, b) => a.id.localeCompare(b.id))
  const sortedRedirects = redirects.toSorted(
    (a, b) =>
      a.pattern.localeCompare(b.pattern) ||
      a.actionId.localeCompare(b.actionId),
  )
  return {
    schemaVersion: 1,
    actionCount: sortedActions.length,
    actions: sortedActions,
    redirects: sortedRedirects,
  }
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'my',
  'new',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'with',
])

const AI_INTENT_TERMS = new Set([
  'ai',
  'agent',
  'claude',
  'codex',
  'copilot',
  'gemini',
  'llm',
  'mcp',
  'model',
  'prompt',
])

const CHECK_INTENT_TERMS = new Set([
  'audit',
  'check',
  'checks',
  'lint',
  'scan',
  'validate',
  'verify',
])

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(term => term.length > 1 && !STOP_WORDS.has(term))
    .map(term =>
      term.length > 3 && term.endsWith('s') && !term.endsWith('ss')
        ? term.slice(0, -1)
        : term,
    )
}

function isReadOnlyChecker(action: ActionEntry): boolean {
  if (action.kind !== 'cli') {
    return false
  }
  const base = path.basename(action.id)
  return base.startsWith('check-')
}

export interface ScoredAction {
  action: ActionEntry
  score: number
}

export function routeIntent(
  registry: ActionsRegistry,
  intent: string,
  limit = 8,
): ActionEntry[] {
  return routeIntentWithScores(registry, intent, limit).map(item => item.action)
}

export function routeIntentWithScores(
  registry: ActionsRegistry,
  intent: string,
  limit = 8,
): ScoredAction[] {
  const normalizedIntent = intent.toLowerCase().trim()
  const terms = [...new Set(tokenize(normalizedIntent))]
  if (terms.length === 0) {
    return []
  }

  const wantsChecker = terms.some(t => CHECK_INTENT_TERMS.has(t))
  const wantsAi = terms.some(t => AI_INTENT_TERMS.has(t))
  const totalDocs = Math.max(registry.actions.length, 1)

  // Precompute token sets and document frequencies for IDF weighting
  const docTokens = registry.actions.map(action => {
    const idTokens = new Set(tokenize(action.id))
    const descTokens = new Set(tokenize(action.describe))
    const helpTokens = new Set(tokenize(action.help ?? ''))
    const intentTokens = new Set(
      (action.intents ?? []).flatMap(item => tokenize(item)),
    )
    const allTokens = new Set([
      ...idTokens,
      ...descTokens,
      ...helpTokens,
      ...intentTokens,
    ])
    return { action, idTokens, descTokens, helpTokens, intentTokens, allTokens }
  })

  const df = new Map<string, number>()
  for (const term of terms) {
    let count = 0
    for (const doc of docTokens) {
      if (doc.allTokens.has(term)) {
        count += 1
      }
    }
    df.set(term, count)
  }

  const scored: Array<{ action: ActionEntry; score: number }> = []
  for (const doc of docTokens) {
    const { action, idTokens, descTokens, helpTokens, intentTokens } = doc
    let score = 0
    let matchedTerms = 0

    for (const term of terms) {
      const idf = Math.log(1 + totalDocs / (1 + (df.get(term) ?? 0)))
      let termScore = 0
      if (intentTokens.has(term)) {
        termScore += 18 * idf
      }
      if (idTokens.has(term)) {
        termScore += 14 * idf
      }
      if (descTokens.has(term)) {
        termScore += 7 * idf
      }
      if (helpTokens.has(term)) {
        termScore += 3 * idf
      }
      if (termScore > 0) {
        matchedTerms += 1
        score += termScore
      }
    }

    if (score === 0) {
      continue
    }

    // Exact or substring match on declared ScriptMeta.intents
    if (action.intents) {
      for (const declared of action.intents) {
        const normDeclared = declared.toLowerCase().trim()
        if (normDeclared === normalizedIntent) {
          score += 120
        } else if (normDeclared.includes(normalizedIntent)) {
          score += 50
        } else if (normalizedIntent.includes(normDeclared)) {
          const ratio = Math.min(
            1,
            normDeclared.length / Math.max(normalizedIntent.length, 1),
          )
          score += Math.round(50 * ratio)
        }
      }
    }

    // Coverage bonus for matching multiple query terms
    if (terms.length > 1) {
      score *= 1 + (matchedTerms / terms.length) * 0.5
    }

    if (action.kind === 'task') {
      score += 4
    }

    if (!wantsAi && action.id.startsWith('.vowen/scripts/ai/')) {
      score *= 0.25
    }

    if (!wantsChecker && isReadOnlyChecker(action)) {
      score *= 0.45
    } else if (action.id.startsWith('packages/check/codify/')) {
      score *= wantsChecker ? 1.35 : 1.15
    } else if (wantsChecker && action.id.startsWith('.vowen/scripts/check/')) {
      score *= 0.9
    }

    scored.push({ action, score })
  }

  return scored
    .toSorted(
      (a, b) => b.score - a.score || a.action.id.localeCompare(b.action.id),
    )
    .slice(0, limit)
}

export function canExecAction(
  action: ActionEntry,
  opts: { yes?: boolean; dryRun?: boolean },
): boolean {
  if (!action.mutates) {
    return true
  }
  return Boolean(opts.yes || opts.dryRun)
}

export function main(argv = process.argv.slice(2)): number {
  const dashDashIdx = argv.indexOf('--')
  const ownArgv = dashDashIdx === -1 ? argv : argv.slice(0, dashDashIdx)
  const forwardedArgs = dashDashIdx === -1 ? [] : argv.slice(dashDashIdx + 1)
  const writeMode = ownArgv.includes('--write')
  const checkMode = ownArgv.includes('--check')
  const jsonMode = ownArgv.includes('--json')
  const outRel = readFlagValue(ownArgv, '--out') ?? DEFAULT_ACTIONS_REGISTRY
  const outPath = path.resolve(REPO_ROOT, outRel)

  if (writeMode || checkMode) {
    const registry = buildActionsRegistry(REPO_ROOT)
    const serialized = `${JSON.stringify(registry, null, 2)}\n`
    if (checkMode) {
      const existing = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
      if (!isCatalogCurrent(existing, serialized)) {
        console.error(
          `Actions registry is stale: ${outRel}. Refresh with: node packages/check/codify/route.mts --write`,
        )
        return 1
      }
      console.log(
        `Actions registry is current (${registry.actionCount} actions).`,
      )
      return 0
    }
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, serialized, 'utf8')
    console.log(`Wrote ${outRel} (${registry.actionCount} actions).`)
    return 0
  }

  const intent = ownArgv
    .filter(arg => !arg.startsWith('-'))
    .join(' ')
    .trim()
  if (!intent) {
    console.error(scriptMeta.help)
    return 1
  }

  const registry: ActionsRegistry = existsSync(outPath)
    ? (JSON.parse(readFileSync(outPath, 'utf8')) as ActionsRegistry)
    : buildActionsRegistry(REPO_ROOT)
  const matches = routeIntent(registry, intent)

  if (jsonMode) {
    console.log(JSON.stringify({ ok: true, intent, matches }, null, 2))
    return 0
  }
  if (matches.length === 0) {
    console.log(
      `No canonical action matched "${intent}". Scaffold one with: node packages/check/codify/scaffold.mts <name>`,
    )
    return 0
  }
  const execMode = ownArgv.includes('--exec')
  if (execMode && matches.length > 0) {
    const top = matches[0]!
    const yes = ownArgv.includes('--yes')
    const dryRun =
      ownArgv.includes('--dry-run') || forwardedArgs.includes('--dry-run')
    if (!canExecAction(top, { yes, dryRun })) {
      console.error(
        `[do] Refusing to --exec mutating action "${top.id}" without --yes or --dry-run.`,
      )
      return 1
    }
    const [bin, ...baseArgs] = top.command.split(/\s+/u)
    const cmdArgs = [
      ...baseArgs,
      ...forwardedArgs,
      ...(dryRun && top.supportsDryRun && !forwardedArgs.includes('--dry-run')
        ? ['--dry-run']
        : []),
    ]
    const res = spawnSync(bin!, cmdArgs, {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    })
    return res.status ?? 1
  }
  for (const match of matches) {
    console.log(`${match.command} — ${match.describe}`)
    if (match.help) {
      console.log(`  ${match.help}`)
    }
  }
  return 0
}

export const scriptMeta: ScriptMeta = {
  describe:
    'Build/verify data/actions-registry.generated.json and route intents to canonical CLIs',
  help: 'Usage: node packages/check/codify/route.mts [<intent>|--write|--check|--json|--exec|--out <path>]',
  json: true,
  replaces: ['which script', 'find script'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}

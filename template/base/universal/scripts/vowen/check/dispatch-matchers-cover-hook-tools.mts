// Keel check — the `.claude/settings.json` dispatcher matcher for each event
// COVERS every tool the bundled hooks for that event actually handle.
//
// The dispatcher (`index.cjs <Event>`) is wired into settings.json
// behind a coarse regex matcher: Claude Code only invokes the dispatcher when
// the current tool matches it. Inside the dispatcher, `hookHandlesTool` then
// does an EXACT-name match against each bundled hook's `tools`. So a tool that
// a hook declares in `tools` but that is ABSENT from the settings matcher never
// reaches the dispatcher — the hook silently never fires for that tool. This is
// exactly how dep-derived-source-nudge (`tools: ['Edit','MultiEdit','Write']`)
// stopped firing on MultiEdit when the coarse matcher listed only `Bash|Edit|Write`.
//
// The matcher is hand-maintained (settings.json is the keel-canonical wiring),
// while the hooks' `tools` are read by gen/hook-dispatch.mts. Nothing tied the
// two together, so they drifted. This check ties them: it reads the eligible
// hooks (via the maker's own collector — single source) and asserts, per event:
//   - no match-all hook, tools omitted: every explicit `tools` token is present
//     in the coarse matcher; a missing token means that hook is silently dead
//     for that tool.
//   - a match-all hook (Stop / SessionStart style): the dispatcher entry must
//     have NO matcher (or `.*`) so it fires on every tool.
// Extra matcher tokens (a regex like `mcp__.*`, a stale tool) are tolerated —
// this is a COVERAGE (subset) check, not equality, so it never false-positives
// on a deliberately-broad matcher.
//
// Usage: node scripts/vowen/check/dispatch-matchers-cover-hook-tools.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import type { EligibleHook } from '../hooks/dispatch-scan.mts'
import { collectEligibleHooks } from '../hooks/dispatch-scan.mts'
import { KEEL_HOOKS_DIR } from '../gen/hook-dispatch.mts'
import { CLAUDE_SETTINGS_JSON, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The dispatcher is wired EITHER as the compile-cache baseline
// (`index.cjs <Event>`) OR the per-machine snapshot fast-path launcher
// (`_shared/dispatch-launcher <Event>`, from setup/hook-snapshot.mts, which
// fail-opens to that baseline). Both front-end the SAME bundled dispatcher, so
// either counts as the wired dispatcher entry for coverage.
const DISPATCHER_CMD_RE =
  /(?:_shared\/dispatch-launcher|hooks\/vowen\/index\.cjs)\s+(\w+)/

export interface DispatcherEntry {
  readonly matcher: string | undefined
  readonly present: boolean
}

export interface CoverageFinding {
  readonly event: string
  readonly kind: 'match-all-needs-catch-all' | 'missing-tools' | 'not-wired'
  readonly matcher: string | undefined
  readonly missing: readonly string[]
}

interface SettingsShape {
  hooks?:
    // A settings.json hooks map; the settings file IS a JSON document.
    // oxlint-disable-next-line keel/prefer-refined-record -- JSON doc
    | Record<
        string,
        Array<{
          hooks?: Array<{ command?: string | undefined }> | undefined
          matcher?: string | undefined
        }>
      >
    | undefined
}

/**
 * A matcher that fires on every tool: absent, empty, or the catch-all regex.
 * Such a matcher is a superset of any explicit tool list, so it always covers.
 */
export function matcherCoversAll(matcher: string | undefined): boolean {
  const trimmed = matcher?.trim()
  return trimmed === undefined || trimmed === '' || trimmed === '.*'
}

/**
 * Pull the dispatcher matcher entry for each event out of a parsed settings
 * shape. The dispatcher entry is the one whose command runs
 * `index.cjs <Event>`; other entries, standalone per-hook wiring, are
 * ignored. Pure + exported for unit tests.
 */
type DispatcherTable =
  // oxlint-disable-next-line keel/prefer-refined-record -- JSON doc
  Record<string, DispatcherEntry>

export function extractDispatcherEntries(
  settings: SettingsShape,
  // The extracted table is keyed by matcher id from a JSON settings document.
  // oxlint-disable-next-line keel/prefer-refined-record -- JSON doc
): DispatcherTable {
  const out: DispatcherTable = {
    __proto__: null,
  } as unknown as DispatcherTable
  const hooks = settings.hooks
  if (!hooks) {
    return out
  }
  const events = Object.keys(hooks)
  for (let i = 0, { length } = events; i < length; i += 1) {
    const event = events[i]!
    const arr = hooks[event] ?? []
    for (let j = 0, al = arr.length; j < al; j += 1) {
      const entry = arr[j]!
      const cmds = entry.hooks ?? []
      let isDispatcher = false
      for (let k = 0, cl = cmds.length; k < cl; k += 1) {
        const cmd = cmds[k]?.command ?? ''
        const m = DISPATCHER_CMD_RE.exec(cmd)
        if (m && m[1] === event) {
          isDispatcher = true
          break
        }
      }
      if (isDispatcher) {
        out[event] = {
          __proto__: null,
          matcher: entry.matcher,
          present: true,
        } as DispatcherEntry
        break
      }
    }
  }
  return out
}

/**
 * The tool surface one event's bundled hooks present to the dispatcher:
 * the union of their explicit tool lists, plus whether any hook declares no
 * tools at all and so needs a catch-all matcher.
 */
export interface EventToolSurface {
  hasMatchAll: boolean
  tools: Set<string>
}

/**
 * Fold the eligible hooks into one tool surface per event. A hook bound to
 * several events contributes its surface to EACH of them — the dispatcher
 * entry is per-event, so the coverage is too.
 */
export function collectEventToolSurfaces(
  hooks: readonly EligibleHook[],
): Map<string, EventToolSurface> {
  const byEvent = new Map<string, EventToolSurface>()
  for (let i = 0, { length } = hooks; i < length; i += 1) {
    const h = hooks[i]!
    for (const event of h.events) {
      const bucket = byEvent.get(event) ?? {
        hasMatchAll: false,
        tools: new Set<string>(),
      }
      if (!h.tools || h.tools.length === 0) {
        bucket.hasMatchAll = true
      } else {
        for (let j = 0, tl = h.tools.length; j < tl; j += 1) {
          bucket.tools.add(h.tools[j]!)
        }
      }
      byEvent.set(event, bucket)
    }
  }
  return byEvent
}

/**
 * The coverage finding for ONE event, or undefined when its dispatcher matcher
 * already routes the whole surface.
 */
export function diagnoseEventCoverage(
  event: string,
  surface: EventToolSurface,
  dispatcher: DispatcherEntry | undefined,
): CoverageFinding | undefined {
  const { hasMatchAll, tools } = surface
  if (!dispatcher?.present) {
    return {
      __proto__: null,
      event,
      kind: 'not-wired',
      matcher: undefined,
      missing: hasMatchAll ? ['<all tools>'] : [...tools].toSorted(),
    } as CoverageFinding
  }
  if (hasMatchAll) {
    return matcherCoversAll(dispatcher.matcher)
      ? undefined
      : ({
          __proto__: null,
          event,
          kind: 'match-all-needs-catch-all',
          matcher: dispatcher.matcher,
          missing: [],
        } as CoverageFinding)
  }
  if (matcherCoversAll(dispatcher.matcher)) {
    return undefined
  }
  const tokens = new Set(
    (dispatcher.matcher ?? '')
      .split('|')
      .map(s => s.trim())
      .filter(Boolean),
  )
  const missing = [...tools].filter(t => !tokens.has(t)).toSorted()
  return missing.length
    ? ({
        __proto__: null,
        event,
        kind: 'missing-tools',
        matcher: dispatcher.matcher,
        missing,
      } as CoverageFinding)
    : undefined
}

/**
 * Diagnose per-event coverage: does each event's dispatcher matcher route every
 * tool its bundled hooks handle? Pure — takes the eligible hooks + the
 * extracted dispatcher entries, returns findings (empty = fully covered).
 */
export function diagnoseDispatcherCoverage(
  hooks: readonly EligibleHook[],
  dispatchers: Readonly<
    // oxlint-disable-next-line keel/prefer-refined-record -- JSON doc
    Record<string, DispatcherEntry>
  >,
): CoverageFinding[] {
  const byEvent = collectEventToolSurfaces(hooks)
  const findings: CoverageFinding[] = []
  const events = [...byEvent.keys()].toSorted()
  for (let i = 0, { length } = events; i < length; i += 1) {
    const event = events[i]!
    const finding = diagnoseEventCoverage(
      event,
      byEvent.get(event)!,
      dispatchers[event],
    )
    if (finding) {
      findings.push(finding)
    }
  }
  return findings
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  let settings: SettingsShape
  try {
    settings = JSON.parse(
      readFileSync(CLAUDE_SETTINGS_JSON, 'utf8'),
    ) as SettingsShape
  } catch {
    logger.fail(
      '[check-dispatch-matchers-cover-hook-tools] could not read/parse .claude/settings.json.',
    )
    logger.error(`  Where: ${path.relative(REPO_ROOT, CLAUDE_SETTINGS_JSON)}`)
    process.exitCode = 1
    return
  }
  const hooks = collectEligibleHooks(KEEL_HOOKS_DIR)
  const dispatchers = extractDispatcherEntries(settings)
  const findings = diagnoseDispatcherCoverage(hooks, dispatchers)
  if (findings.length) {
    logger.fail(
      '[check-dispatch-matchers-cover-hook-tools] a settings.json dispatcher matcher does not cover its bundled hooks.',
    )
    for (let i = 0, { length } = findings; i < length; i += 1) {
      const f = findings[i]!
      logger.error(`  Where: settings.json hooks.${f.event} dispatcher entry`)
      if (f.kind === 'not-wired') {
        logger.error(
          `  Saw:   bundled ${f.event} hooks exist but no index.cjs ${f.event} entry is wired`,
        )
        logger.error(
          `  Wanted: a dispatcher entry routing ${f.missing.join(', ')} to the dispatcher`,
        )
      } else if (f.kind === 'match-all-needs-catch-all') {
        logger.error(
          `  Saw:   a match-all ${f.event} hook, but the matcher is \`${f.matcher}\` (restrictive)`,
        )
        logger.error(
          '  Wanted: no matcher (or `.*`) so the dispatcher fires on every tool',
        )
      } else {
        logger.error(
          `  Saw:   matcher \`${f.matcher}\` omits: ${f.missing.join(', ')}`,
        )
        logger.error(
          `  Wanted: the matcher to include every tool a bundled ${f.event} hook declares`,
        )
      }
    }
    logger.error(
      '  Fix:   add the missing tool(s) to the matcher in .claude/settings.json (template/base/universal first, then cascade).',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      '[check-dispatch-matchers-cover-hook-tools] every dispatcher matcher covers its bundled hooks.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks settings.json dispatcher matchers cover every tool the bundled hooks handle',
  help: `Usage: node scripts/vowen/check/dispatch-matchers-cover-hook-tools.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

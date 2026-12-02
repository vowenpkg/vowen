#!/usr/bin/env node
/*
 * @file Generate the STATIC hook dispatch table the rolldown bundle is built
 *   from. The dispatcher (`shared/dispatch-bundled.mts`) can't use a dynamic
 *   `import(path.join(HOOKS_DIR, rel))` — a dynamic specifier is opaque to the
 *   bundler, so nothing would get bundled. This maker scans
 *   `.claude/hooks/vowen/<name>/index.mts` (via `collectEligibleHooks` in
 *   `shared/dispatch-scan.mts`), keeps only the hooks that are BUNDLE-SAFE
 *   (entrypoint-guarded so importing them doesn't fire `main()`, AND exporting a
 *   pure `run(payload)`), and writes
 *   `.claude/hooks/vowen/shared/dispatch-table.generated.mts`: one STATIC `import` per
 *   eligible hook, grouped by hook event. Re-run after adding/removing an
 *   eligible hook, then rebuild the bundle (`build/hook-bundle.mts`).
 *
 *   The same tables are mirrored into `packages/ai/catalog/hooks/vowen/shared`
 *   because the SHIPPED payload depends on them: `shared/excluded-entry.mts`
 *   statically re-exports `dispatch-table.excluded.generated.mts`, so the excluded pack
 *   cannot bundle without it. They are gitignored, so a clean checkout has none.
 *
 *   Usage: `node .vowen/scripts/gen/hook-dispatch.mts [--check] [-o <dir>]`
 *     --check       exit 2 if the on-disk table differs from freshly generated.
 *     --output, -o  root the template/base/universal writes under <dir> instead of the
 *                   repo. A caller that exercises the producer under test points
 *                   this at os.tmpdir() so the run leaves the checkout alone.
 */

import { writeGeneratedOutput } from './generated-output.mts'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import {
  CATALOG_VOWEN_HOOKS_DIR,
  DISPATCH_MANIFEST_PATH,
  DISPATCH_TABLE_EXCLUDED_PATH,
  DISPATCH_TABLE_PATH,
  DISPATCH_TABLE_SNAPSHOT_PATH,
  VOWEN_HOOKS_DIR,
  REPO_ROOT,
} from '../paths.mts'
import type { EligibleHook } from '../hooks/dispatch-scan.mts'
import { collectEligibleHooks } from '../hooks/dispatch-scan.mts'
import { hasVowenHookSource } from '../member/vowen-source-present.mts'

// Dispatch + bundle paths are owned by paths.mts (1 path, 1 reference);
// re-export them so existing consumers keep importing them from this module.
export {
  DISPATCH_DIR,
  DISPATCH_ENTRY_PATH,
  DISPATCH_MANIFEST_PATH,
  DISPATCH_TABLE_PATH,
  VOWEN_HOOKS_DIR,
  HOOK_BUNDLE_PATH,
  resolveHookBundleOut,
} from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Render the dispatch-table.generated.mts source from the eligible-hook list.
 * Each hook gets a STATIC import, so rolldown bundles it, and a table row keyed
 * by event.
 */
export type TableVariant = 'excluded' | 'full' | 'snapshot'

const VARIANT_BANNER: Record<TableVariant, string> = {
  __proto__: null,
  excluded:
    '// Snapshot-EXCLUDED hooks only (@dispatch-snapshot-exclude): bundled to\n' +
    '// vowen-pack.excluded.generated.cjs and spliced in by deserialize-main at runtime.',
  full: '// Static dispatch table: every bundle-safe vowen hook, grouped by event.',
  snapshot:
    '// Snapshot-SAFE hooks only (no @dispatch-snapshot-exclude): the set frozen\n' +
    '// into the V8 startup snapshot. EXCLUDED_HOOK_HINTS names the event→tools\n' +
    '// surface of the split-out hooks so deserialize-main loads\n' +
    '// vowen-pack.excluded.generated.cjs only when a dispatch could need it.',
} as Record<TableVariant, string>

/**
 * The event→tools surface of the snapshot-excluded hooks: `null` for an event
 * with an any-tool excluded hook, else the deduped tool union. Frozen into
 * the snapshot table so deserialize-main can skip loading the excluded
 * bundle for irrelevant dispatches.
 */
export function renderExcludedHints(excluded: readonly EligibleHook[]): string {
  const byEvent = new Map<string, Set<string> | null>()
  for (const hook of excluded) {
    for (const event of hook.events) {
      const prior = byEvent.get(event)
      if (prior === null) {
        continue
      }
      if (hook.tools.length === 0) {
        // null is a tri-state sentinel distinct from Map#get's own
        // undefined-for-absent-key, and mirrors the emitted
        // `readonly string[] | null` EXCLUDED_HOOK_HINTS contract.
        // See above.
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- see
        byEvent.set(event, null)
        continue
      }
      const set = prior ?? new Set<string>()
      for (const tool of hook.tools) {
        set.add(tool)
      }
      byEvent.set(event, set)
    }
  }
  const events = [...byEvent.keys()].toSorted()
  const rows = events.map(event => {
    const tools = byEvent.get(event)
    const literal =
      tools === null || tools === undefined
        ? 'null'
        : `[${[...tools]
            .toSorted()
            .map(t => `'${t}'`)
            .join(', ')}]`
    return `  '${event}': ${literal},`
  })
  return (
    `export const EXCLUDED_HOOK_HINTS: Record<\n` +
    `  string,\n` +
    `  readonly string[] | null\n` +
    `> = {\n` +
    `  __proto__: null,\n` +
    (rows.length ? rows.join('\n') + '\n' : '') +
    `} as Record<string, readonly string[] | null>\n`
  )
}

export function renderDispatchTable(
  hooks: readonly EligibleHook[],
  variant: TableVariant = 'full',
  allHooks: readonly EligibleHook[] = hooks,
): string {
  const importLines = hooks.map(
    (h, i) => `import { hook as hook${i} } from '../${h.name}/index.mts'`,
  )
  const byEvent = new Map<string, Array<{ idx: number; hook: EligibleHook }>>()
  for (let idx = 0, { length } = hooks; idx < length; idx += 1) {
    const hook = hooks[idx]!
    // A multi-event hook gets one row per event, all pointing at the SAME
    // imported `check` — one module, several surfaces.
    for (const event of hook.events) {
      const list = byEvent.get(event) ?? []
      list.push({ hook, idx })
      byEvent.set(event, list)
    }
  }
  const events = [...byEvent.keys()].toSorted()
  const tableBody = events
    .map(event => {
      const rows = byEvent
        .get(event)!
        .map(({ hook, idx }) => {
          const toolsLiteral = hook.tools.length
            ? `[${hook.tools.map(t => `'${t}'`).join(', ')}]`
            : 'undefined'
          return `    { name: '${hook.name}', check: hook${idx}.check, tools: ${toolsLiteral} },`
        })
        .join('\n')
      return `  '${event}': [\n${rows}\n  ],`
    })
    .join('\n')
  // Every variant exports the hints: dispatch-snapshot-entry imports them
  // through './dispatch-table.generated.mts', which resolves to the FULL table outside
  // the snapshot build, dev runs, type-checking, and to the snapshot variant
  // inside it — the export must exist in both.
  const hints =
    '\n' + renderExcludedHints(allHooks.filter(h => h.snapshotExcluded))
  return (
    `// GENERATED by .vowen/scripts/gen/hook-dispatch.mts — do not edit by hand.\n` +
    VARIANT_BANNER[variant] +
    `\n` +
    `// Re-run the maker after adding/removing an eligible hook, then rebuild\n` +
    `// the bundle with .vowen/scripts/build/hook-bundle.mts.\n` +
    `\n` +
    `import type { DispatchHookEntry } from './dispatch-hook.mts'\n` +
    `\n` +
    (importLines.length ? importLines.join('\n') + '\n\n' : '\n') +
    `export const DISPATCH_TABLE: Record<string, readonly DispatchHookEntry[]> = {\n` +
    `  __proto__: null,\n` +
    (tableBody ? tableBody + '\n' : '') +
    `} as unknown as Record<string, readonly DispatchHookEntry[]>\n` +
    hints
  )
}

function renderVariantFromHooks(
  all: readonly EligibleHook[],
  variant: TableVariant,
): string {
  const subset =
    variant === 'full'
      ? all
      : all.filter(h => h.snapshotExcluded === (variant === 'excluded'))
  return renderDispatchTable(subset, variant, all)
}

export function generateDispatchTableSource(
  hooksDir: string,
  variant: TableVariant = 'full',
): string {
  return renderVariantFromHooks(collectEligibleHooks(hooksDir), variant)
}

export type ManifestHookEntry =
  | string
  | { readonly path: string; readonly triggers: readonly string[] }

export interface ManifestGroup {
  readonly matcher: string
  readonly hooks: readonly ManifestHookEntry[]
}

export type DispatchManifestShape = Record<string, readonly ManifestGroup[]>

/**
 * Render the dep-0 dispatch manifest the bootstrap dispatcher (`shared/
 * dispatch.mts`) routes off. Keyed by EVENT; each event is an array of `{
 * matcher, hooks }` groups. `matcher` is `tools.join('|')` in DECLARED order
 * (`''` for a no-tool event like Stop/SessionStart), so two hooks whose tool
 * arrays differ only in order land in DISTINCT groups. A hook with no triggers
 * is the bare path string; one with triggers is `{ path, triggers }`. Ordering
 * is canonical + deterministic: events sorted, matcher groups sorted by
 * matcher, hooks sorted by name within a group. Output matches
 * JSON.stringify(_, null, 2) plus a trailing newline (the committed manifest's
 * byte shape).
 */
export function renderDispatchManifest(hooks: readonly EligibleHook[]): string {
  const byEvent = new Map<string, Map<string, EligibleHook[]>>()
  for (let i = 0, { length } = hooks; i < length; i += 1) {
    const hook = hooks[i]!
    const matcher = hook.tools.join('|')
    for (const event of hook.events) {
      let byMatcher = byEvent.get(event)
      if (!byMatcher) {
        byMatcher = new Map<string, EligibleHook[]>()
        byEvent.set(event, byMatcher)
      }
      const list = byMatcher.get(matcher)
      if (list) {
        list.push(hook)
      } else {
        byMatcher.set(matcher, [hook])
      }
    }
  }
  const events = [...byEvent.keys()].toSorted()
  const entries = events.map((event): [string, ManifestGroup[]] => {
    const byMatcher = byEvent.get(event)!
    const matchers = [...byMatcher.keys()].toSorted()
    const groups: ManifestGroup[] = matchers.map(matcher => {
      const groupHooks = [...byMatcher.get(matcher)!].toSorted((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )
      const hookEntries: ManifestHookEntry[] = groupHooks.map(hook => {
        const rel = `vowen/${hook.name}/index.mts`
        return hook.triggers.length
          ? { path: rel, triggers: [...hook.triggers] }
          : rel
      })
      return { __proto__: null, matcher, hooks: hookEntries }
    })
    return [event, groups]
  })
  // Object.fromEntries preserves the sorted insertion order for JSON.stringify.
  const manifest: DispatchManifestShape = Object.fromEntries(entries)
  return `${JSON.stringify(manifest, undefined, 2)}\n`
}

export function generateDispatchManifestSource(hooksDir: string): string {
  return renderDispatchManifest(collectEligibleHooks(hooksDir))
}

export const TABLE_OUTPUTS: ReadonlyArray<readonly [TableVariant, string]> = [
  ['full', DISPATCH_TABLE_PATH],
  ['snapshot', DISPATCH_TABLE_SNAPSHOT_PATH],
  ['excluded', DISPATCH_TABLE_EXCLUDED_PATH],
]

/*
 * The `--output <dir>` / `-o <dir>` value, or undefined for this checkout.
 *
 * Exported for the unit test: the flag decides whether a run mutates the source
 * tree, so its parse is worth pinning rather than asserting through a real
 * generate. Accepts the `--output=<dir>` spelling too, since that is how a
 * caller composing the command from a variable tends to write it.
 */
export function parseOutputRoot(argv: readonly string[]): string | undefined {
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--output' || arg === '-o') {
      return argv[i + 1]
    }
    if (arg.startsWith('--output=')) {
      return arg.slice('--output='.length)
    }
  }
  return undefined
}

export async function main(): Promise<void> {
  // A bundle-only member has no per-hook SOURCE dirs — a regen over the absent
  // dirs renders EMPTY tables + manifest and overwrites the release-shipped
  // full ones (and --check would false-fail comparing empty-vs-shipped). The
  // dispatch artifacts are built + validated at the source repo.
  if (!hasVowenHookSource(REPO_ROOT, VOWEN_HOOKS_DIR)) {
    logger.log(
      '[gen/hook-dispatch] no vowen hook source (bundle-only) — dispatch artifacts ship via the release bundle.',
    )
    return
  }
  const checkOnly = process.argv.includes('--check')
  const all = collectEligibleHooks(VOWEN_HOOKS_DIR)
  if (checkOnly) {
    for (const [variant, outPath] of TABLE_OUTPUTS) {
      const generated = renderVariantFromHooks(all, variant)
      let onDisk = ''
      try {
        onDisk = readFileSync(outPath, 'utf8')
      } catch {
        onDisk = ''
      }
      if (onDisk !== generated) {
        logger.error(
          `${path.basename(outPath)} is stale. Regenerate:\n` +
            `  node .vowen/scripts/gen/hook-dispatch.mts`,
        )
        process.exitCode = 2
        return
      }
    }
    const manifestGenerated = renderDispatchManifest(all)
    let manifestOnDisk = ''
    try {
      manifestOnDisk = readFileSync(DISPATCH_MANIFEST_PATH, 'utf8')
    } catch {
      manifestOnDisk = ''
    }
    if (manifestOnDisk !== manifestGenerated) {
      logger.error(
        'dispatch-manifest.generated.json is stale (the dep-0 bootstrap dispatcher routes\n' +
          `  off it, so a stale manifest leaves hooks silently inert on that path).\n` +
          `  Where: ${path.relative(REPO_ROOT, DISPATCH_MANIFEST_PATH)}\n` +
          '  Saw:   the committed manifest differs from a regen over the current hook dirs.\n' +
          '  Fix:   node .vowen/scripts/gen/hook-dispatch.mts',
      )
      process.exitCode = 2
      return
    }
    logger.log('dispatch tables + manifest are current.')
    return
  }
  for (const [variant, outPath] of TABLE_OUTPUTS) {
    // The outputs live inside the sync-locked hook mirror; the shared helper
    // lifts the read-only lock around each regeneration write.
    writeGeneratedOutput(outPath, renderVariantFromHooks(all, variant))
  }
  writeGeneratedOutput(DISPATCH_MANIFEST_PATH, renderDispatchManifest(all))
  // The ahead-of-time TypeBox validators belong to the same generated set: a
  // hook the bundle pulls in IMPORTS them, so a tree with tables but no
  // validators does not type-check or bundle. This maker is the pure-JS,
  // cross-platform regen CI runs after install, so it emits them too.
  const { writeHookValidators } = await import('./hook-validators.mts')
  writeHookValidators()
  writeTemplateDispatchTables({ outputRoot: parseOutputRoot(process.argv) })
  const excluded = all.filter(h => h.snapshotExcluded).length
  logger.log(
    `Wrote ${path.relative(REPO_ROOT, DISPATCH_TABLE_PATH)} (+snapshot/excluded variants) ` +
      `+ ${path.relative(REPO_ROOT, DISPATCH_MANIFEST_PATH)}: ` +
      `${all.length} bundle-safe hook${all.length === 1 ? '' : 's'}, ${excluded} snapshot-excluded.`,
  )
}

/*
 * Mirror every generated table variant + the manifest into `template/base/universal`.
 *
 * Dogfood: the vowen carries a `template/base/universal/` a member does not. The
 * template's CI readers and the publish-bundle walk both need these, and both
 * are gitignored + never committed, so a fresh checkout has NONE of them.
 *
 * Exported because two callers need it and only one of them used to run it.
 * `build/hook-snapshot.mts` bundles `vowen-pack.excluded.generated.cjs` from the TEMPLATE
 * `excluded-entry.mts`, which statically re-exports `./dispatch-table.excluded.generated.mts`
 * — so on a clean clone that build resolved an import nothing had written yet and
 * died with UNRESOLVED_IMPORT. Generating here rather than at each call site keeps
 * the writer single-source: a second copy of this loop would drift from
 * TABLE_OUTPUTS the first time a variant is added.
 *
 * Pure JS, no rolldown, so it runs cross-platform in CI setup where
 * build-hook-bundle's native rolldown spawn does not. Computed relative to
 * REPO_ROOT so the file stays sync-safe with no vowen-only imports.
 */
export interface TemplateDispatchTableOptions {
  /*
   * Write only the variants MISSING from disk, leaving present ones untouched.
   *
   * The pack builder passes this. It runs twice, once per hook root, and the
   * shipped-pack pass already writes these exact paths from the template tree
   * through DISPATCH_TABLE_PATH. An unconditional rewrite there is redundant,
   * and a redundant write of generated state that another test in the same
   * vitest tree then imports is how a suite pollutes itself: the observed
   * failure was a LATER test reading a table this rewrote. Filling only the
   * gap is the whole job on a clean clone, and it cannot clobber a correct
   * table.
   */
  readonly onlyIfMissing?: boolean | undefined
  /*
   * Root the `template/base/universal/...` writes under this directory instead of
   * REPO_ROOT. `--output` / `-o` on the CLI.
   *
   * These tables are gitignored generated state that the SHIPPED payload
   * depends on, so the producer has to write real files somewhere. Without an
   * output root the only place to write them is this checkout, which makes any
   * caller that exercises the producer a mutator of the source tree: a test
   * doing that leaves the tables holding whatever hook set its run implied, and
   * a later reader in the same tree gets that instead of the committed shape.
   * With a root, a caller under test points at `os.tmpdir()` and the checkout
   * is untouched.
   */
  readonly outputRoot?: string | undefined
}

export function writeTemplateDispatchTables(
  options?: TemplateDispatchTableOptions | undefined,
): void {
  const { onlyIfMissing = false, outputRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as TemplateDispatchTableOptions
  if (
    !onlyIfMissing &&
    outputRoot === REPO_ROOT &&
    VOWEN_HOOKS_DIR === CATALOG_VOWEN_HOOKS_DIR
  ) {
    return
  }
  const templateDispatch = path.join(
    outputRoot,
    path.relative(REPO_ROOT, CATALOG_VOWEN_HOOKS_DIR),
    'shared',
  )
  // A member repo carries no `template/base/universal`, so an absent dir means "nothing
  // to mirror" and the whole job is a no-op. An explicit outputRoot is a caller
  // naming a destination, so create it instead of silently skipping — a test
  // pointing at a fresh os.tmpdir() would otherwise get a quiet no-op and
  // assert against nothing.
  if (outputRoot !== REPO_ROOT) {
    mkdirSync(templateDispatch, { recursive: true })
  }
  if (existsSync(templateDispatch)) {
    // The template mirror is sync-locked read-only in the vowen just
    // like the live outputs above; lift the lock around each write.
    // Mirror EVERY table variant (full / snapshot / excluded), not just the
    // full one: the variants are generated + gitignored, so a clean CI checkout
    // has none of them, and a static re-export of the excluded table (see
    // shared/excluded-entry.mts) then reads as an import the sync never
    // delivers. The live-output loop above already writes all three.
    // Generated from the TEMPLATE hooks dir, not the live one. A gate-scoped
    // hook lives in template/base/conditional/<gate>, so it is absent here — and it
    // must be: the release bundle ships template/base/universal, and a table importing a
    // hook the member never receives is an import the sync cannot deliver.
    // A repo that DOES declare the gate regenerates its own table locally, where
    // the merged layers put the hook in place.
    //
    // The SOURCE stays rooted at this checkout even when the output moves: the
    // committed template hook set is what the shipped payload must describe, so
    // an output root redirects where the tables land, never what they contain.
    const templateHooksDir = CATALOG_VOWEN_HOOKS_DIR
    let templateHooks: EligibleHook[] | undefined
    const getTemplateHooks = () =>
      (templateHooks ??= collectEligibleHooks(templateHooksDir))
    for (const [variant, outPath] of TABLE_OUTPUTS) {
      const target = path.join(templateDispatch, path.basename(outPath))
      if (onlyIfMissing && existsSync(target)) {
        continue
      }
      writeGeneratedOutput(
        target,
        renderVariantFromHooks(getTemplateHooks(), variant),
      )
    }
    const templateManifest = path.join(
      templateDispatch,
      'dispatch-manifest.generated.json',
    )
    if (!onlyIfMissing || !existsSync(templateManifest)) {
      writeGeneratedOutput(
        templateManifest,
        renderDispatchManifest(getTemplateHooks()),
      )
    }
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'generate the static hook dispatch table the rolldown hook bundle is built from',
  help: `Usage: node .vowen/scripts/gen/hook-dispatch.mts [flags]
  --check          exit 2 when the on-disk table differs from freshly generated
  --output, -o     write the template/base/universal tables under this dir instead of the
                   repo, so a caller under test leaves the checkout untouched`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

/**
 * @file Keel oxlint config as a composable factory. `oxlintrc.json` stays the
 *   canonical data (rules / overrides / ignorePatterns — managed by
 *   `sync-oxlint-rules.mts`, cascaded byte-identical). This module wraps that
 *   JSON in a `config(opts)` factory so a downstream repo can `import` it, call
 *   it, and augment the result IN JS — adding its own `jsPlugins` and `rules`.
 *   Why a factory instead of oxlint's `extends`: oxlint's `extends` does NOT
 *   merge `plugins` / `categories` / `ignorePatterns`, and it resolves
 *   `ignorePatterns` / `jsPlugins` / `overrides[].files` globs relative to the
 *   EXTENDING file's directory — so a `.config/repo/` overlay re-roots every
 *   keel glob to the wrong base and silently drops the keel's
 *   relax-overrides. A JS factory sidesteps all of that: the repo config
 *   imports `config()`, gets one fully-resolved object, and spreads its own
 *   additions on top. The merged config loads from the repo's
 *   `.config/repo/oxlint.config.mts`, so the keel's repo-root-relative globs
 *   (`**∕scripts/**`, `**∕.config/**`, …) match from the working directory as
 *   written. The one resolution detail the factory MUST own: `jsPlugins` paths
 *   in the JSON are written relative to THIS file's directory
 *   (`./oxlint-plugin/...`). When a repo config imports this factory, oxlint
 *   would otherwise resolve those against the repo config's directory and fail
 *   to load. So the factory rewrites each relative `jsPlugins` entry to an
 *   absolute path anchored at `import.meta.url`. Repo-supplied `jsPlugins` are
 *   appended verbatim (they're relative to the repo config, which is where
 *   oxlint loads the final object). Usage (downstream
 *   `.config/repo/oxlint.config.mts`): import { config } from
 *   '../vowen/oxlint.config.mts' export default config({ jsPlugins:
 *   ['./oxlint-plugin/index.mts'], rules: { 'socket-repo/my-rule': 'error' },
 *   })
 */

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'oxlint'

import base from './oxlintrc.json' with { type: 'json' }

import {
  GENERATED_GLOBS,
  withAuthoredBuildExceptions,
} from '../../scripts/vowen/constants/generated-globs.mts'

export interface OxlintConfigOptions {
  /**
   * Extra `jsPlugins` entries, repo-local oxlint plugins. Relative paths are
   * resolved by oxlint against the importing config's directory, so a repo
   * passing `./oxlint-plugin/index.mts` gets its own plugin. Merged AFTER the
   * keel plugin, so both load.
   */
  jsPlugins?: readonly string[] | undefined
  /**
   * Extra rule activations merged over the keel rules. Repo-specific rules
   * (e.g. a `socket-repo/*` rule) go here.
   */
  rules?: Record<string, unknown> | undefined
  /**
   * Extra `overrides` blocks appended after the keel overrides. Globs are
   * matched relative to the working directory, repo root, same as the keel
   * blocks.
   */
  overrides?: readonly unknown[] | undefined
  /**
   * Extra `ignorePatterns` appended to the keel list.
   */
  ignorePatterns?: readonly string[] | undefined
}

const keelConfigDir = fileURLToPath(new URL('.', import.meta.url))

/**
 * Build the keel oxlint config object, optionally augmented for a repo.
 */
export function config(
  options?: OxlintConfigOptions | undefined,
): Record<string, unknown> {
  const opts = { __proto__: null, ...options } as OxlintConfigOptions
  const {
    jsPlugins: baseJsPlugins,
    overrides: baseOverrides,
    rules: baseRules,
    ignorePatterns: baseIgnorePatterns,
    ...rest
  } = base as Record<string, unknown>
  // `$schema` is JSON-editor metadata; oxlint ignores it on the object, so
  // it's harmless to leave on `rest`. (Destructuring it to a throwaway would
  // trip keel/no-underscore-identifier.)
  return {
    ...rest,
    jsPlugins: [
      ...((baseJsPlugins as string[] | undefined) ?? []).map(
        resolveKeelJsPlugin,
      ),
      ...(opts.jsPlugins ?? []),
    ],
    ignorePatterns: [
      ...((baseIgnorePatterns as string[] | undefined) ?? []),
      // Generated/vendored trees — shared with test + format from one source
      // so the ignore surfaces can't drift. See constants/generated-globs.mts.
      ...withAuthoredBuildExceptions(GENERATED_GLOBS),
      ...(opts.ignorePatterns ?? []),
    ],
    overrides: [
      ...((baseOverrides as unknown[] | undefined) ?? []),
      ...(opts.overrides ?? []),
    ],
    rules: {
      ...(baseRules as Record<string, unknown> | undefined),
      ...opts.rules,
    },
  }
}

// The keel `keel/*` plugin ships two ways: rule SOURCE in the keel
// (edited + tested live, no rebuild loop) and the rolldown bundle
// `oxlint-plugin.generated.mjs` in members, the rule source dirs don't cascade.
// Whichever spelling the JSON carries, the factory prefers source when present
// and falls back to the bundle.
const KEEL_PLUGIN_ENTRIES: ReadonlySet<string> = new Set([
  './oxlint-plugin.generated.mjs',
  './oxlint-plugin/index.mts',
])

/**
 * Rewrite a keel `jsPlugins` entry to an absolute path. The keel plugin entry
 * resolves source-first (bundle fallback — see KEEL_PLUGIN_ENTRIES); other
 * relative entries are anchored at this file's directory so they resolve no
 * matter which config imports the factory; non-relative entries (bare
 * specifiers) pass through unchanged.
 */
export function resolveKeelJsPlugin(entry: string): string {
  if (KEEL_PLUGIN_ENTRIES.has(entry)) {
    const source = `${keelConfigDir}oxlint-plugin/index.mts`
    return existsSync(source)
      ? source
      : `${keelConfigDir}oxlint-plugin.generated.mjs`
  }
  if (entry.startsWith('./')) {
    return `${keelConfigDir}${entry.slice(2)}`
  }
  if (entry.startsWith('../')) {
    return fileURLToPath(new URL(entry, import.meta.url))
  }
  return entry
}

// Oxlint loads the config from this module's default export.
// Wrapped in defineConfig() per oxlint's loader requirement (it rejects a
// bare default export); defineConfig is an identity-shaped validator.
// oxlint-disable-next-line keel/no-default-export -- oxlint loads the config
export default defineConfig(config())

/**
 * @file Rolldown build for the vowen oxlint plugin bundle. Bundles the plugin
 *   entry (`.config/oxlint-plugin/index.mts`) + every `vowen/*` rule it
 *   imports into a single ESM `.config/oxlint-plugin.generated.mjs`, so a
 *   member receives ONE loadable plugin artifact instead of the ~100 rule
 *   source dirs each currently a workspace package. The rule SOURCE lives once
 *   in the vowen (edited + tested there); members run the bundle via
 *   `jsPlugins: ["./oxlint-plugin.generated.mjs"]`. Modeled on
 *   hook-bundle.config.mts. ESM output (not CJS): the plugin entry is native
 *   ESM (`export default`) and oxlint's jsPlugins loader resolves an ESM
 *   module's default export. Not minified (vowen hard rule — a lint plugin must
 *   stay auditable), no source maps. node: built-ins stay external. Input +
 *   output paths come from .vowen/scripts/paths.mts (1 path, 1 reference — same
 *   as the hook config).
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { RolldownOptions } from 'rolldown'

import { directCjsCalls } from '../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'

import {
  OXLINT_PLUGIN_BUNDLE_PATH,
  OXLINT_PLUGIN_SOURCE_ENTRY,
} from '../../.vowen/scripts/paths.mts'

const configPath = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(configPath), '../..')

const config: RolldownOptions = {
  experimental: {
    attachDebugInfo: 'none',
    cache: {
      assumeUnchanged: ['**/node_modules/**'],
      buildDependencies: [configPath, path.join(repoRoot, 'pnpm-lock.yaml')],
      dir: path.join(repoRoot, 'node_modules/.cache/rolldown/oxlint-plugin'),
    },
  },
  external: [/^node:/, 'rolldown/utils'],
  input: OXLINT_PLUGIN_SOURCE_ENTRY,
  output: {
    charset: 'ascii',
    codeSplitting: false,
    comments: {
      annotation: true,
      jsdoc: false,
      legal: true,
    },
    file: OXLINT_PLUGIN_BUNDLE_PATH,
    format: 'esm',
    // Vowen hard rule: never minify a lint plugin — it must stay readable so a
    // reviewer can audit what runs. Enforced by vowen/no-minified-bundler-output.
    minify: false,
    postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : ''),
    sourcemap: false,
  },
  platform: 'node',
  plugins: [directCjsCalls()],
}

export default config

/**
 * @file Rolldown builds for code-is-law bundles:
 *   1. `packages/check/code-is-law/_dist/code-is-law.generated.mjs` — full
 *      unified library + CLI (all ~185 modules + 90 declarative rule packs).
 *   2. `packages/check/code-is-law/_dist/code-is-law-scoped.generated.mjs` —
 *      lightweight tree-shaken pre-commit bundle (~19 scoped checks only).
 *   Modeled on `.config/rolldown/oxlint-plugin.config.mts`.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { RolldownOptions } from 'rolldown'

const configPath = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(configPath), '../..')

function makeBundleConfig(
  cacheName: string,
  inputRel: string,
  outputRel: string,
): RolldownOptions {
  return {
    experimental: {
      attachDebugInfo: 'none',
      cache: {
        assumeUnchanged: ['**/node_modules/**'],
        buildDependencies: [configPath, path.join(repoRoot, 'pnpm-lock.yaml')],
        dir: path.join(repoRoot, 'node_modules/.cache/rolldown', cacheName),
      },
    },
    external: [/^node:/],
    input: path.join(repoRoot, inputRel),
    output: {
      codeSplitting: false,
      file: path.join(repoRoot, outputRel),
      format: 'esm',
      minify: false,
      sourcemap: false,
    },
    platform: 'node',
  }
}

const config: RolldownOptions[] = [
  makeBundleConfig(
    'code-is-law',
    'packages/check/code-is-law/bundle-entry.mts',
    'packages/check/code-is-law/_dist/code-is-law.generated.mjs',
  ),
  makeBundleConfig(
    'code-is-law-scoped',
    'packages/check/code-is-law/scoped-entry.mts',
    'packages/check/code-is-law/_dist/code-is-law-scoped.generated.mjs',
  ),
  makeBundleConfig(
    'code-is-law-hook',
    'packages/check/code-is-law/hook-entry.mts',
    'packages/check/code-is-law/_dist/code-is-law-hook.generated.mjs',
  ),
]

export default config

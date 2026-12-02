/**
 * @file Rolldown builds for codify bundles:
 *
 *   1. `packages/check/codify/dist/codify.generated.mjs` — full unified
 *      library + CLI (all ~185 modules + 90 declarative rule packs).
 *   2. `packages/check/codify/dist/codify-scoped.generated.mjs` —
 *      lightweight tree-shaken pre-commit bundle (~19 scoped checks only).
 *      Modeled on `.config/rolldown/oxlint-plugin.config.mts`.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { RolldownOptions } from 'rolldown'

import { directCjsCalls } from '../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'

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
      charset: 'ascii',
      codeSplitting: false,
      comments: {
        annotation: true,
        jsdoc: false,
        legal: true,
      },
      file: path.join(repoRoot, outputRel),
      format: 'esm',
      minify: false,
      postBanner: chunk =>
        chunk.isEntry ? '//# allFunctionsCalledOnLoad' : '',
      sourcemap: false,
    },
    platform: 'node',
    plugins: [directCjsCalls()],
  }
}

const config: RolldownOptions[] = [
  makeBundleConfig(
    'codify',
    'packages/check/codify/bundle-entry.mts',
    'packages/check/codify/dist/codify.generated.mjs',
  ),
  makeBundleConfig(
    'codify-scoped',
    'packages/check/codify/scoped-entry.mts',
    'packages/check/codify/dist/codify-scoped.generated.mjs',
  ),
  makeBundleConfig(
    'codify-hook',
    'packages/check/codify/hook-entry.mts',
    'packages/check/codify/dist/codify-hook.generated.mjs',
  ),
]

export default config

/**
 * @file Rolldown build for the snapshot-EXCLUDED hooks bundle. Sibling of
 *   `hook-bundle-snapshot.config.mts`: hooks tagged
 *   `@dispatch-snapshot-exclude` can't be frozen into the V8 startup snapshot
 *   (their module-eval graphs hold native [Foreign] handles the serializer
 *   refuses), so they're bundled separately from the generated
 *   `dispatch-table.excluded.generated.mts` and required lazily by the
 *   deserialize-main at runtime. Plain runtime CJS — no snapshot build-pass
 *   shims needed — mirroring the main `hook-bundle.config.mts` (single chunk,
 *   node: externals, the same lib stubs).
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { directCjsCalls } from '../../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'

import type { RolldownOptions } from 'rolldown'

import {
  DISPATCH_DIR,
  EXCLUDED_BUNDLE_PATH,
} from '../../../.vowen/scripts/paths.mts'
import { createBundleStubPlugin } from '../bundle/stub.mts'
import { createBundleRegionsPlugin } from '../bundle/regions.mts'

const configPath = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(configPath), '../../..')

const config: RolldownOptions = {
  experimental: {
    attachDebugInfo: 'none',
    cache: {
      assumeUnchanged: ['**/node_modules/**'],
      buildDependencies: [
        configPath,
        path.join(repoRoot, '.config/rolldown/bundle/stub.mts'),
        path.join(repoRoot, '.config/rolldown/bundle/regions.mts'),
        path.join(repoRoot, '.config/rolldown/snapshot-console-shim.mts'),
        path.join(repoRoot, 'pnpm-lock.yaml'),
      ],
      dir: path.join(
        repoRoot,
        'node_modules/.cache/rolldown/hook-bundle-excluded',
      ),
    },
  },
  // `semver` rides along with the node: builtins: the semver stub these
  // bundles inherit emits a bare `require('semver')` inside a lazy Proxy, and
  // rolldown resolves it against the store path of the module it replaced,
  // where no semver sibling exists. External leaves the require for Node.
  external: [
    /^node:[^c]/,
    /^node:c[^o]/,
    /^node:co[^n]/,
    /^node:con[^s]/,
    /^node:cons[^o]/,
    /^node:conso[^l]/,
    /^node:consol[^e]/,
    /^node:console.+/,
    'semver',
  ],
  input: path.join(DISPATCH_DIR, 'excluded-entry.mts'),
  output: {
    charset: 'ascii',
    // Single chunk for the same reason as the main bundle: the loader
    // requires ONE file, and lazy runtime import()s must inline.
    codeSplitting: false,
    comments: {
      annotation: true,
      jsdoc: false,
      legal: true,
    },
    file: EXCLUDED_BUNDLE_PATH,
    format: 'cjs',
    // Treeshaking retains Rolldown's default module side-effect behavior.
    // oxlint-disable-next-line vowen/no-minified-bundler-output -- Startup size.
    minify: true,
    sourcemap: false,
  },
  platform: 'node',
  plugins: [
    directCjsCalls(),
    {
      name: 'snapshot-console-shim',
      resolveId: {
        cache: true,
        handler(source) {
          if (source === 'node:console') {
            return path.resolve('.config/rolldown/snapshot-console-shim.mts')
          }
          return null
        },
      },
    },
    createBundleRegionsPlugin(),
    // Same reachability stubs as the main bundle — the excluded hooks run in
    // a plain runtime process, but the glob/sort subgraphs are still dead
    // weight on the dispatch path.
    createBundleStubPlugin({
      stubPattern: /@vowen\/lib(?:-stable)?\/.*\/(?:globs|sorts)\.js$/,
    }),
    // Lazy-semver proxy, same rationale as hook-bundle.config.mts: inlined
    // semver's circular comparator require breaks at module-eval; defer to
    // first access.
    createBundleStubPlugin({
      stubPattern: /@vowen\/lib(?:-stable)?\/.*\/external\/semver\.js$/,
      stubCode:
        'let real;' +
        "const load = () => (real ??= require('semver'));" +
        'const lazy = new Proxy(function () {}, {' +
        '  get: (_t, p) => load()[p],' +
        '  apply: (_t, thisArg, args) => load().apply(thisArg, args),' +
        '  construct: (_t, args) => Reflect.construct(load(), args),' +
        '});' +
        'module.exports = lazy;',
    }),
  ],
  treeshake: true,
}

export default config

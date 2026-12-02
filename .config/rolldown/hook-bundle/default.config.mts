/**
 * @file Rolldown build for the vowen hook dispatch bundle. Bundles the
 *   dispatcher entry (`shared/dispatch-entry.mts`), the generated static
 *   dispatch table, every bundle-safe hook it imports, the `shared/` helpers,
 *   and only the reachable utility methods into a single CJS
 *   `dist/vowen-pack.generated.cjs`. Lives under `.config/rolldown/` mandatory
 *   tier, not `.config/repo/rolldown/`, opt-in tier:
 *   `.vowen/scripts/build/hook-bundle.mts` is a mandatory `scripts/vowen`
 *   script every vowen repo carries, so it needs this config unconditionally —
 *   cascading it opt-in left members unable to resolve the rolldown entry.
 *   Output is CJS (not type-stripped ESM .mts) on purpose: V8's compile cache
 *   reliably caches AND auto-flushes plain CJS, so the hand-written `index.cjs`
 *   loader's `enableCompileCache` actually persists between spawns. No source
 *   maps or `.d.ts`. node: built-ins stay external, the bundle runs under Node,
 *   which has them. Heavy unreachable lib subgraphs are stubbed via the
 *   vowen-canonical `createBundleStubPlugin`.
 */

import path from 'node:path'

import { directCjsCalls } from '../../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'
import { fileURLToPath } from 'node:url'

import type { RolldownOptions } from 'rolldown'

import {
  DISPATCH_ENTRY_PATH,
  resolveHookBundleOut,
} from '../../../.vowen/scripts/paths.mts'
// createBundleStubPlugin lives alongside this config in the mandatory
// `.config/rolldown/` tier (shared with hook-bundle-snapshot.config.mts
// and the trimming-bundle skill) — promoted from the opt-in repo tier.
import { createBundleStubPlugin } from '../bundle/stub.mts'
import { createBundleRegionsPlugin } from '../bundle/regions.mts'

const configPath = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(configPath), '../../..')

// 1 path, 1 reference: the dispatch entry + bundle output are constructed once
// in gen/hook-dispatch.mts (resolveHookBundleOut honors VOWEN_HOOK_BUNDLE_OUT
// so the freshness test can target an isolated os.tmpdir). Never reconstruct
// them here.
const config: RolldownOptions = {
  experimental: {
    attachDebugInfo: 'none',
    cache: {
      assumeUnchanged: ['**/node_modules/**'],
      buildDependencies: [
        configPath,
        path.join(repoRoot, '.config/rolldown/bundle/stub.mts'),
        path.join(repoRoot, '.config/rolldown/bundle/regions.mts'),
        path.join(repoRoot, 'pnpm-lock.yaml'),
      ],
      dir: path.join(
        repoRoot,
        'node_modules/.cache/rolldown/hook-bundle-default',
      ),
    },
  },
  // node: built-ins are provided by the runtime; never bundle them.
  // `semver` rides along with the node: builtins: the semver stub these
  // bundles inherit emits a bare `require('semver')` inside a lazy Proxy, and
  // rolldown resolves it against the store path of the module it replaced,
  // where no semver sibling exists. External leaves the require for Node.
  external: [/^node:/, 'semver'],
  input: DISPATCH_ENTRY_PATH,
  output: {
    charset: 'ascii',
    // Force a SINGLE chunk. A bundled hook may use a lazy runtime `import()`
    // (`judgment-nudge` does `await import('compromise')` inside its check fn) —
    // rolldown's default code-splits that into a second chunk, but `index.cjs`
    // requires ONE `vowen-pack.generated.cjs`, so a multi-chunk output fails the build
    // (`output.dir must be used, not output.file`). `codeSplitting: false` inlines
    // every dynamic import into the one chunk. (The compile-cache path eval's at
    // require time, not snapshot-build, so the inlined module just loads normally.)
    codeSplitting: false,
    comments: {
      annotation: true,
      jsdoc: false,
      legal: true,
    },
    file: resolveHookBundleOut(),
    format: 'cjs',
    // Treeshaking retains Rolldown's default module side-effect behavior.
    // oxlint-disable-next-line vowen/no-minified-bundler-output -- Startup size.
    minify: true,
    // Post-minification V8 explicit compile hint for startup hook execution
    // (see https://rolldown.rs/reference/OutputOptions.postBanner#adding-a-v8-compile-hint-to-a-startup-chunk).
    postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : ''),
    sourcemap: false,
  },
  platform: 'node',
  plugins: [
    directCjsCalls(),
    createBundleRegionsPlugin(),
    // Drop heavy utility subgraphs the dispatch surface
    // never reaches. The hook bundle only touches the logger, the spawn
    // wrappers, and small string/path helpers; the glob (picomatch) and sort
    // (semver + npm-pack) subgraphs are statically reachable but never run.
    // Verify reachability before widening this pattern.
    createBundleStubPlugin({
      // Matches package utility modules ending in /globs.js or /sorts.js.
      stubPattern: /@vowen\/lib(?:-stable)?\/.*\/(?:globs|sorts)\.js$/,
    }),
    // Lazy-`semver` stub, mirrors the snapshot config. `alpha-sort-nudge` deep-
    // imports `sorts/natural` (NOT the `sorts.js` barrel the stub above catches),
    // which transitively pulls `external/semver.js`; semver's `index.js` builds
    // `new Comparator(">=0.0.0-0")` at module-eval, and once `codeSplitting: false`
    // INLINES the semver tree into the one chunk the circular `comparator → SemVer`
    // require resolves to an incomplete export — `TypeError: SemVer is not a
    // constructor` at `require('../vowen-pack.generated.cjs')` time (the loader fails open, silently
    // dropping every hook). No bundled hook calls a semver fn on the dispatch path
    // (alpha-sort-nudge only wants `naturalCompare`), so a lazy Proxy that defers the
    // real `require('semver')` to first ACCESS keeps the module importable while the
    // never-accessed `new Comparator` never runs. Required since the codemod made
    // the dynamic-import hook eligible → `codeSplitting: false` → semver inlined.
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

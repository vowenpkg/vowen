import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as PackageExportsModule from '../../../../.vowen/scripts/gen/package-exports.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/gen/package-exports.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

interface LogCall {
  level: 'log' | 'success'
  message: string
}

interface PackageExportsMockState {
  logs: LogCall[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: ((dir: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.packageExportsMocks')
const mockState: PackageExportsMockState = {
  logs: [],
  repoRoot: os.tmpdir(),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:package-exports-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packageExportsMocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
            state.repoRoot = dir
          }
        `,
      }
    }
    if (url === 'mock:package-exports-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packageExportsMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push({ level: 'log', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:package-exports-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }\n',
      }
    }
    if (url === 'mock:package-exports-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packageExportsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:package-exports-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:package-exports-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:package-exports-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:package-exports-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = (await import(SCRIPT_URL)) as typeof PackageExportsModule

const {
  applyAliases,
  applyBrowserConditions,
  browserSiblingTarget,
  buildBrowserField,
  buildExportsMap,
  DEFAULT_IGNORE_GLOBS,
  detectExt,
  isDtsExt,
  isPrivatePath,
  matchesGlob,
  NODE_BUILTINS,
  nodePinMismatchMessage,
  privatePathMatcher,
  publicPathFor,
  readJson,
  readNodeVersionPin,
  runGenerator,
  sortExportsMap,
  writePackageJson,
} = mod

function makeTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-exports-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('entrypoint registers runGenerator with runMain when loaded as main module', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.fn, runGenerator)
  assert.match(
    mockState.runMainCalls[0]?.meta.describe ?? '',
    /generate a package\.json exports map/u,
  )
  assert.match(
    mockState.runMainCalls[0]?.meta.help ?? '',
    /package-exports\.mts/u,
  )
  assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

  const cli = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /generate a package\.json exports map/u)
})

test('privatePathMatcher and isPrivatePath enforce default and custom privacy segments', () => {
  const defaultRe = privatePathMatcher()
  assert.equal(defaultRe.test('_secret.js'), true)
  assert.equal(defaultRe.test('dist/_internal/helper.js'), true)
  assert.equal(defaultRe.test('dist/external/vendor.js'), true)
  assert.equal(defaultRe.test('dist/public.js'), false)

  assert.equal(isPrivatePath('dist\\_internal\\helper.js'), true)
  assert.equal(isPrivatePath('dist/public.js'), false)
  assert.equal(isPrivatePath('dist/internal/helper.js'), false)
  assert.equal(
    isPrivatePath('dist/internal/helper.js', ['a+b', 'internal']),
    true,
  )
  assert.equal(isPrivatePath('dist/a+b/helper.js', ['a+b', 'internal']), true)
  assert.equal(isPrivatePath('dist/axb/helper.js', ['a+b', 'internal']), false)
  assert.ok(DEFAULT_IGNORE_GLOBS.includes('test/**'))
})

test('detectExt, isDtsExt, and publicPathFor normalize extensions and index barrels', () => {
  assert.equal(detectExt('dist/index.d.ts'), '.d.ts')
  assert.equal(detectExt('dist/index.d.mts'), '.d.mts')
  assert.equal(detectExt('dist/index.d.cts'), '.d.cts')
  assert.equal(detectExt('dist/index.mjs'), '.mjs')
  assert.equal(detectExt('package.json'), '.json')

  assert.equal(isDtsExt('.d.ts'), true)
  assert.equal(isDtsExt('.d.mts'), true)
  assert.equal(isDtsExt('.d.cts'), true)
  assert.equal(isDtsExt('.js'), false)

  assert.equal(publicPathFor('dist/index.js', 'dist'), '.')
  assert.equal(publicPathFor('dist/sub/index.d.mts', 'dist'), './sub')
  assert.equal(publicPathFor('dist/sub/mod.mjs', 'dist'), './sub/mod')
  assert.equal(publicPathFor('dist\\meta.json', 'dist'), './meta.json')
  assert.equal(publicPathFor('package.json', 'dist'), './package.json')
  assert.equal(publicPathFor('index.js', ''), '.')
})

test('matchesGlob handles literal prefixes, single-segment *, and multi-segment **', () => {
  assert.equal(matchesGlob('./arrays', './arrays'), true)
  assert.equal(matchesGlob('./arrays/sort', './arrays'), true)
  assert.equal(matchesGlob('./arrays-extra', './arrays'), false)
  assert.equal(matchesGlob('./arrays/foo.js', './arrays/*.js'), true)
  assert.equal(matchesGlob('./arrays/sub/foo.js', './arrays/*.js'), false)
  assert.equal(matchesGlob('./arrays/sub/foo.js', './arrays/**'), true)
  assert.equal(matchesGlob('./logger/browser', '**/browser'), true)
})

test('browserSiblingTarget and applyBrowserConditions handle overrides, self-routes, and consumed siblings', () => {
  assert.equal(
    browserSiblingTarget('./dist/index.js'),
    './dist/index.browser.js',
  )
  assert.equal(browserSiblingTarget('./dist/a.mjs'), './dist/a.browser.mjs')
  assert.equal(browserSiblingTarget('./dist/b.cjs'), './dist/b.browser.cjs')
  assert.equal(browserSiblingTarget('./package.json'), undefined)

  const map: Record<string, PackageExportsModule.ExportConditions | string> = {
    '.': {
      source: './src/index.ts',
      types: './dist/index.d.ts',
      default: './dist/index.js',
    },
    './index.browser': {
      types: './dist/index.browser.d.ts',
      default: './dist/index.browser.js',
    },
    './arrays': {
      types: './dist/arrays.d.ts',
      default: './dist/arrays.js',
    },
    './types-only': {
      types: './dist/types-only.d.ts',
    },
    './pre-configured': {
      browser: './dist/pre.browser.js',
      default: './dist/pre.js',
    },
    './package.json': './package.json',
  }

  applyBrowserConditions(map, {
    outDir: 'dist',
    browser: ['./arrays', './arrays/**', './index.browser'],
  })

  assert.equal(map['./index.browser'], undefined)
  assert.deepEqual(map['.'], {
    source: './src/index.ts',
    types: './dist/index.d.ts',
    browser: './dist/index.browser.js',
    default: './dist/index.js',
  })
  assert.deepEqual(map['./arrays'], {
    source: undefined,
    browser: {
      types: './dist/arrays.d.ts',
      default: './dist/arrays.js',
    },
    types: './dist/arrays.d.ts',
    default: './dist/arrays.js',
  })
  assert.deepEqual(map['./types-only'], {
    types: './dist/types-only.d.ts',
  })
  assert.equal(map['./package.json'], './package.json')

  // Omitted browser config is a no-op when no siblings exist.
  const noBrowserMap: Record<
    string,
    PackageExportsModule.ExportConditions | string
  > = {
    './plain': { default: './dist/plain.js' },
  }
  applyBrowserConditions(noBrowserMap, { outDir: 'dist' })
  assert.deepEqual(noBrowserMap['./plain'], { default: './dist/plain.js' })
})

test('applyAliases copies targets, skips missing targets, and splices browserTo overrides', () => {
  const map: Record<string, PackageExportsModule.ExportConditions | string> = {
    './logger/node': {
      source: './src/logger/node.ts',
      types: './dist/logger/node.d.ts',
      default: './dist/logger/node.js',
    },
    './logger/browser': {
      types: './dist/logger/browser.d.ts',
      default: './dist/logger/browser.js',
    },
    './meta.json': './dist/meta.json',
  }

  applyAliases(map, { outDir: 'dist' })
  applyAliases(map, {
    outDir: 'dist',
    aliases: [
      { from: './missing-alias', to: './does-not-exist' },
      {
        from: './logger',
        to: './logger/node',
        browserTo: './logger/browser',
      },
      {
        from: './logger-fallback',
        to: './logger/node',
        browserTo: './meta.json',
      },
      { from: './meta-alias.json', to: './meta.json' },
    ],
  })

  assert.equal(map['./missing-alias'], undefined)
  assert.deepEqual(map['./logger'], {
    source: './src/logger/node.ts',
    browser: {
      types: './dist/logger/browser.d.ts',
      default: './dist/logger/browser.js',
    },
    types: './dist/logger/node.d.ts',
    default: './dist/logger/node.js',
  })
  assert.equal(map['./logger-fallback'], map['./logger/node'])
  assert.equal(map['./meta-alias.json'], './dist/meta.json')
})

test('buildExportsMap builds conditions in order, merges dts/runtime twins, and applies publicNames and sorting', () => {
  const result = buildExportsMap(
    {
      outDir: 'dist',
      browser: ['./arrays'],
      aliases: [{ from: './alias-arrays', to: './arrays' }],
      publicNames: { './renamed-src': './public-name' },
      privateSegments: ['internal'],
    },
    [
      'package.json',
      'dist/_private.js',
      'dist/internal/secret.js',
      'dist/index.js',
      'dist/index.d.ts',
      // Declaration arrives BEFORE runtime file to exercise source/default merge branch.
      'dist/dts-first.d.ts',
      'dist/dts-first.js',
      // Dual runtime files with no declaration twin exercise fallback types resolution on merge.
      'dist/dual.js',
      'dist/dual.mjs',
      'dist/arrays.js',
      'dist/renamed-src.js',
    ],
    new Set(['index.ts', 'dts-first.ts']),
    new Set(['dist/arrays.d.mts']),
  )

  assert.deepEqual(Object.keys(result), [
    '.',
    './alias-arrays',
    './arrays',
    './dts-first',
    './dual',
    './public-name',
    './package.json',
  ])
  assert.deepEqual(result['.'], {
    source: './src/index.ts',
    types: './dist/index.d.ts',
    default: './dist/index.js',
  })
  assert.deepEqual(result['./dts-first'], {
    source: './src/dts-first.ts',
    types: './dist/dts-first.d.ts',
    default: './dist/dts-first.js',
  })
  assert.deepEqual(result['./dual'], {
    source: undefined,
    types: undefined,
    default: './dist/dual.mjs',
  })
  assert.deepEqual(result['./arrays'], {
    source: undefined,
    browser: {
      types: './dist/arrays.d.mts',
      default: './dist/arrays.js',
    },
    types: './dist/arrays.d.mts',
    default: './dist/arrays.js',
  })
  assert.equal(result['./package.json'], './package.json')
})

test('sortExportsMap orders ., ./index, sorted subpaths, and trailing json entries', () => {
  const sorted = sortExportsMap({
    './z.json': './z.json',
    './a.json': './a.json',
    './b': './b.js',
    './index': './index.js',
    './a': './a.js',
    '.': './root.js',
  })
  assert.deepEqual(Object.keys(sorted), [
    '.',
    './index',
    './a',
    './b',
    './a.json',
    './z.json',
  ])

  const withoutMain = sortExportsMap({
    './b': './b.js',
    './a': './a.js',
  })
  assert.deepEqual(Object.keys(withoutMain), ['./a', './b'])
})

test('nodePinMismatchMessage, readNodeVersionPin, and buildBrowserField handle pins and builtins', t => {
  assert.equal(nodePinMismatchMessage('v26.12.0', undefined), undefined)
  assert.equal(nodePinMismatchMessage('v26.12.0', 'lts/*'), undefined)
  assert.equal(nodePinMismatchMessage('invalid', '26.0.0'), undefined)
  assert.equal(nodePinMismatchMessage('v26.12.0', '26.1.0'), undefined)
  const mismatch = nodePinMismatchMessage('v26.12.0', '24.11.0')
  assert.match(mismatch ?? '', /refusing to write/u)
  assert.match(mismatch ?? '', /Saw:   Node major 26; wanted major 24/u)

  const dir = makeTempDir(t)
  assert.equal(readNodeVersionPin(dir), undefined)
  writeFileSync(path.join(dir, '.node-version'), '   \n', 'utf8')
  assert.equal(readNodeVersionPin(dir), undefined)
  writeFileSync(path.join(dir, '.node-version'), '26.12.0\n', 'utf8')
  assert.equal(readNodeVersionPin(dir), '26.12.0')

  const customBrowser = buildBrowserField(['fs', '_http_agent', 'node:test'])
  assert.deepEqual(customBrowser, {
    _http_agent: false,
    fs: false,
    'node:fs': false,
    'node:test': false,
  })

  const defaultBrowser = buildBrowserField()
  assert.ok(NODE_BUILTINS.includes('fs'))
  assert.equal(defaultBrowser['fs'], false)
  assert.equal(defaultBrowser['node:fs'], false)
})

test('readJson and writePackageJson round-trip JSON with trailing newline', async t => {
  const dir = makeTempDir(t)
  const pkgPath = path.join(dir, 'package.json')
  await writePackageJson(pkgPath, { name: 'sample', version: '1.0.0' })
  assert.equal(
    readFileSync(pkgPath, 'utf8'),
    '{\n  "name": "sample",\n  "version": "1.0.0"\n}\n',
  )
  assert.deepEqual(await readJson(pkgPath), {
    name: 'sample',
    version: '1.0.0',
  })
})

test('runGenerator logs no-op when package-exports.config.mts is absent', async t => {
  const repoRoot = makeTempDir(t)
  mockState.logs = []
  mockState.setRepoRoot?.(repoRoot)

  await runGenerator()

  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'log')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /no scripts\/repo\/package-exports\.config\.mts/u,
  )
})

test('runGenerator writes singular export entry with default outDir globs and no engines/browser', async t => {
  const repoRoot = makeTempDir(t)
  mockState.logs = []
  mockState.setRepoRoot?.(repoRoot)

  mkdirSync(path.join(repoRoot, 'scripts', 'repo'), { recursive: true })
  mkdirSync(path.join(repoRoot, 'dist'), { recursive: true })
  mkdirSync(path.join(repoRoot, 'src'), { recursive: true })
  writeFileSync(
    path.join(repoRoot, 'scripts', 'repo', 'package-exports.config.mts'),
    'export const config = { outDir: "dist" }\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'single-pkg' }, null, 2),
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'src', 'index.ts'),
    'export const x = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'dist', 'index.js'),
    'export const x = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'dist', 'index.d.ts'),
    'export declare const x: number\n',
    'utf8',
  )

  await runGenerator()

  const updated = JSON.parse(
    readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(updated['exports'], {
    '.': {
      source: './src/index.ts',
      types: './dist/index.d.ts',
      default: './dist/index.js',
    },
  })
  assert.equal(updated['browser'], undefined)
  assert.equal(updated['engines'], undefined)
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /wrote 1 export entry to package\.json/u,
  )
})

test('runGenerator supports packageDir, empty outDir, llms.txt, browser stubs, and nodeRange', async t => {
  const repoRoot = makeTempDir(t)
  const pkgDir = path.join(repoRoot, 'packages', 'sub')
  mockState.logs = []
  mockState.setRepoRoot?.(repoRoot)

  mkdirSync(path.join(repoRoot, 'scripts', 'repo'), { recursive: true })
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(
    path.join(repoRoot, '.node-version'),
    `${process.version}\n`,
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'scripts', 'repo', 'package-exports.config.mts'),
    `export const packageDir = ${JSON.stringify(pkgDir)}
export const config = {
  outDir: '',
  files: ['index.js', 'extra.js'],
  ignore: ['ignored.js'],
  browser: ['*'],
  nodeRange: '>=22',
}
`,
    'utf8',
  )
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: 'sub-pkg', engines: { pnpm: '>=10' } }, null, 2),
    'utf8',
  )
  writeFileSync(path.join(pkgDir, 'index.js'), 'export const a = 1\n', 'utf8')
  writeFileSync(
    path.join(pkgDir, 'index.d.ts'),
    'export declare const a: number\n',
    'utf8',
  )
  writeFileSync(path.join(pkgDir, 'extra.js'), 'export const b = 2\n', 'utf8')
  writeFileSync(path.join(pkgDir, 'llms.txt'), '# docs\n', 'utf8')

  await runGenerator()

  const updated = JSON.parse(
    readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(updated['exports'], {
    '.': {
      browser: {
        types: './index.d.ts',
        default: './index.js',
      },
      types: './index.d.ts',
      default: './index.js',
    },
    './extra': {
      browser: {
        default: './extra.js',
      },
      default: './extra.js',
    },
    './llms.txt': './llms.txt',
  })
  assert.equal(
    (updated['browser'] as Record<string, unknown>)['node:fs'],
    false,
  )
  assert.deepEqual(updated['engines'], {
    pnpm: '>=10',
    node: '>=22',
  })
  assert.equal(mockState.logs.at(-1)?.level, 'success')
  assert.match(
    mockState.logs.at(-1)?.message ?? '',
    /wrote 3 export entries to packages\/sub\/package\.json/u,
  )

  // Also cover nodeRange when package.json has no prior engines field and empty outDir without files override.
  const repoRoot2 = makeTempDir(t)
  mockState.setRepoRoot?.(repoRoot2)
  mkdirSync(path.join(repoRoot2, 'scripts', 'repo'), { recursive: true })
  writeFileSync(
    path.join(repoRoot2, 'scripts', 'repo', 'package-exports.config.mts'),
    'export const config = { outDir: "", nodeRange: ">=22" }\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot2, 'package.json'),
    JSON.stringify({ name: 'root-flat' }, null, 2),
    'utf8',
  )
  writeFileSync(path.join(repoRoot2, 'index.js'), 'export {}\n', 'utf8')
  await runGenerator()
  const updated2 = JSON.parse(
    readFileSync(path.join(repoRoot2, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.deepEqual(updated2['engines'], { node: '>=22' })
})

test('runGenerator throws when browser config is set and .node-version mismatches running Node major', async t => {
  const repoRoot = makeTempDir(t)
  mockState.logs = []
  mockState.setRepoRoot?.(repoRoot)

  mkdirSync(path.join(repoRoot, 'scripts', 'repo'), { recursive: true })
  const currentMajor = Number(process.versions.node.split('.')[0])
  const mismatchedMajor = currentMajor === 18 ? 20 : 18
  writeFileSync(
    path.join(repoRoot, '.node-version'),
    `${mismatchedMajor}.0.0\n`,
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'scripts', 'repo', 'package-exports.config.mts'),
    'export const config = { outDir: "dist", browser: ["."] }\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'mismatch-pkg' }, null, 2),
    'utf8',
  )

  await assert.rejects(() => runGenerator(), /refusing to write/u)
})

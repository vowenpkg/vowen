import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface MockState {
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number | undefined | void
    meta: { describe: string; help: string; json: string }
  }>
  syncRepoRoot?: ((next: string) => void) | undefined
}

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/published-dist-is-readable.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const MOCK_KEY = Symbol.for('vowen.test.publishedDistIsReadableMocks')

const mockState: MockState = {
  logs: [],
  repoRoot: DEFAULT_REPO_ROOT,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pdir-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishedDistIsReadableMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:pdir-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishedDistIsReadableMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:pdir-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pdir-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.publishedDistIsReadableMocks')
          export function runMain(fn, meta) {
            globalThis[key].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pdir-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pdir-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pdir-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pdir-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  bundlerPinsNoMinify,
  checkDistDir,
  collectFindings,
  findBundlerConfig,
  isLikelyMinified,
  publishesDist,
  runCheck,
  walkFiles,
} =
  await import('../../../../.vowen/scripts/check/published-dist-is-readable.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pdir-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoRoot: string, rel: string, content: string): string {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

test('registers entrypoint with runMain and main sets process.exitCode', t => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

  const dir = makeTempRepo(t)
  const prevRoot = mockState.repoRoot
  const prevExitCode = process.exitCode
  mockState.repoRoot = dir
  mockState.syncRepoRoot?.(dir)
  mockState.logs = []
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    process.exitCode = prevExitCode
  })

  mockState.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && /OK — no bundled-dist/.test(l.message),
    ),
  )
})

test('publishesDist returns true only when files is an array containing "dist"', () => {
  assert.equal(publishesDist({}), false)
  assert.equal(publishesDist({ files: 'dist' }), false)
  assert.equal(publishesDist({ files: ['src', 'README.md'] }), false)
  assert.equal(publishesDist({ files: ['dist', 'LICENSE'] }), true)
})

test('findBundlerConfig searches root, .config/vowen, and .config/repo', t => {
  const emptyDir = makeTempRepo(t)
  assert.equal(findBundlerConfig(emptyDir), undefined)

  const repoCfgDir = makeTempRepo(t)
  const expectedRepoCfg = writeRepoFile(
    repoCfgDir,
    '.config/repo/rollup.config.js',
    'export default {}',
  )
  assert.equal(findBundlerConfig(repoCfgDir), expectedRepoCfg)

  const vowenCfgDir = makeTempRepo(t)
  const expectedVowenCfg = writeRepoFile(
    vowenCfgDir,
    '.config/vowen/rolldown.config.mts',
    'export default {}',
  )
  writeRepoFile(vowenCfgDir, '.config/repo/rolldown.config.mts', '')
  assert.equal(findBundlerConfig(vowenCfgDir), expectedVowenCfg)

  const rootCfgDir = makeTempRepo(t)
  const expectedRootCfg = writeRepoFile(
    rootCfgDir,
    'rolldown.config.ts',
    'export default {}',
  )
  writeRepoFile(rootCfgDir, '.config/vowen/rolldown.config.mts', '')
  assert.equal(findBundlerConfig(rootCfgDir), expectedRootCfg)
})

test('bundlerPinsNoMinify checks literal minify: false token', () => {
  assert.equal(bundlerPinsNoMinify('export default { minify: false }'), true)
  assert.equal(bundlerPinsNoMinify('export default { minify : false, }'), true)
  assert.equal(bundlerPinsNoMinify('export default { minify: true }'), false)
  assert.equal(
    bundlerPinsNoMinify('export default { minify: falseFlag }'),
    false,
  )
  assert.equal(bundlerPinsNoMinify(''), false)
})

test('walkFiles returns empty for missing dir and recurses into subdirectories', t => {
  const dir = makeTempRepo(t)
  assert.deepEqual(walkFiles(path.join(dir, 'missing')), [])

  const a = writeRepoFile(dir, 'dist/index.js', 'export const x = 1\n')
  const b = writeRepoFile(dir, 'dist/sub/chunk.mjs', 'export const y = 2\n')
  assert.deepEqual(
    walkFiles(path.join(dir, 'dist')).toSorted(),
    [a, b].toSorted(),
  )
})

test('isLikelyMinified evaluates trimmed average line length against threshold', () => {
  assert.equal(isLikelyMinified(''), false)
  assert.equal(isLikelyMinified('   \n\t  '), false)
  assert.equal(isLikelyMinified('const a = 1;\nconst b = 2;\n'), false)
  assert.equal(isLikelyMinified('x'.repeat(300)), false)
  assert.equal(isLikelyMinified(`${'x'.repeat(300)}\n\n\n`), false)
  assert.equal(isLikelyMinified('x'.repeat(301)), true)
  assert.equal(isLikelyMinified(`${'x'.repeat(350)}\n${'y'.repeat(350)}`), true)
})

test('checkDistDir flags .map files, samples JS files, and skips unreadable entries', t => {
  const dir = makeTempRepo(t)
  const distDir = path.join(dir, 'dist')
  mkdirSync(distDir, { recursive: true })

  writeRepoFile(dir, 'dist/index.js.map', '{}')
  writeRepoFile(dir, 'dist/nested/chunk.cjs.map', '{}')
  writeRepoFile(dir, 'dist/a.js', 'export const a = 1\n')
  writeRepoFile(dir, 'dist/b.mjs', 'export const b = 2\n')
  writeRepoFile(dir, 'dist/c.cjs', 'module.exports = 3\n')
  writeRepoFile(dir, 'dist/d.js', 'z'.repeat(400))
  // Broken symlink triggers readFileSync catch -> continue
  symlinkSync(path.join(distDir, 'missing.js'), path.join(distDir, 'broken.js'))

  const findings = checkDistDir(distDir, 'packages/foo')
  assert.equal(findings.length, 3)
  assert.equal(
    findings.filter(f => f.what === 'Source map published in a bundled dist')
      .length,
    2,
  )
  const minified = findings.find(
    f => f.what === 'Published dist appears minified',
  )
  assert.ok(minified)
  assert.equal(minified.where, 'd.js')
  assert.match(minified.saw, /^packages\/foo:/)
})

test('checkDistDir caps minification sampling at SAMPLE_FILE_COUNT (5)', t => {
  const dir = makeTempRepo(t)
  const distDir = path.join(dir, 'dist')
  for (let i = 1; i <= 5; i += 1) {
    writeRepoFile(dir, `dist/f${i}.js`, `export const v${i} = ${i}\n`)
  }
  // 6th file in alphabetical traversal order is minified but outside the 5-file sample
  writeRepoFile(dir, 'dist/z-extra.js', 'm'.repeat(500))

  assert.deepEqual(checkDistDir(distDir, '.'), [])
})

test('collectFindings handles missing config, bad/missing package.json, unbuilt dist, and unreadable config', t => {
  const noConfig = makeTempRepo(t)
  writeRepoFile(noConfig, 'package.json', JSON.stringify({ files: ['dist'] }))
  assert.deepEqual(collectFindings(noConfig), [])

  const noPublishingPkgs = makeTempRepo(t)
  writeRepoFile(
    noPublishingPkgs,
    'rolldown.config.mts',
    'export default { minify: true }',
  )
  writeRepoFile(
    noPublishingPkgs,
    'pnpm-workspace.yaml',
    ['packages:', '  - packages/*'].join('\n'),
  )
  // Root has no package.json -> hits !existsSync(pkgJsonPath)
  // Package a has invalid JSON -> hits JSON.parse catch
  writeRepoFile(noPublishingPkgs, 'packages/a/package.json', '{bad json')
  // Package b does not publish dist
  writeRepoFile(
    noPublishingPkgs,
    'packages/b/package.json',
    JSON.stringify({ files: ['src'] }),
  )
  assert.deepEqual(collectFindings(noPublishingPkgs), [])

  const dirConfigAndUnbuiltDist = makeTempRepo(t)
  // Make rolldown.config.mts a directory so existsSync is true and readFileSync throws EISDIR
  mkdirSync(path.join(dirConfigAndUnbuiltDist, 'rolldown.config.mts'))
  writeRepoFile(
    dirConfigAndUnbuiltDist,
    'package.json',
    JSON.stringify({ files: ['dist'] }),
  )
  // Also add a workspace package with built dist containing a map file
  writeRepoFile(
    dirConfigAndUnbuiltDist,
    'pnpm-workspace.yaml',
    ['packages:', '  - packages/*'].join('\n'),
  )
  writeRepoFile(
    dirConfigAndUnbuiltDist,
    'packages/sub/package.json',
    JSON.stringify({ files: ['dist'] }),
  )
  writeRepoFile(dirConfigAndUnbuiltDist, 'packages/sub/dist/out.js.map', '{}')

  const findings = collectFindings(dirConfigAndUnbuiltDist)
  assert.equal(findings.length, 2)
  assert.equal(
    findings[0]?.what,
    'Bundler config does not explicitly pin `minify: false`',
  )
  assert.equal(findings[1]?.what, 'Source map published in a bundled dist')
  assert.match(findings[1]!.saw, /^packages\/sub:/)
})

test('collectFindings checks root package when dist is built and passes when clean', t => {
  const dir = makeTempRepo(t)
  writeRepoFile(
    dir,
    '.config/vowen/rolldown.config.mts',
    'export default { minify: false }',
  )
  writeRepoFile(dir, 'package.json', JSON.stringify({ files: ['dist'] }))
  writeRepoFile(dir, 'dist/index.mjs', 'export const ok = true\n')

  assert.deepEqual(collectFindings(dir), [])

  writeRepoFile(dir, 'dist/index.mjs.map', '{}')
  const findings = collectFindings(dir)
  assert.equal(findings.length, 1)
  assert.match(findings[0]!.saw, /^\.:/)
})

test('runCheck prints OK on clean repo and report-only findings on violations', t => {
  const cleanDir = makeTempRepo(t)
  mockState.logs = []
  assert.equal(runCheck(cleanDir), 0)
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /OK — no bundled-dist/)

  const badDir = makeTempRepo(t)
  writeRepoFile(badDir, 'rolldown.config.mts', 'export default {}')
  writeRepoFile(badDir, 'package.json', JSON.stringify({ files: ['dist'] }))
  writeRepoFile(badDir, 'dist/index.js', 'a'.repeat(400))

  mockState.logs = []
  assert.equal(runCheck(badDir), 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        /\(report-only\) 2 published-dist readability finding\(s\):/.test(
          l.message,
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && /Finding 1:/.test(l.message),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && /Finding 2:/.test(l.message),
    ),
  )
})

test('CLI entrypoint runs under isMainModule via node --import registerHooks', t => {
  const dir = makeTempRepo(t)
  const preloadPath = path.join(dir, 'preload.mjs')
  const pathsMockUrl = `data:text/javascript,${encodeURIComponent(
    `export const REPO_ROOT = ${JSON.stringify(dir)}`,
  )}`

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = pathToFileURL(${JSON.stringify(TARGET_SCRIPT_PATH)}).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathsMockUrl)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const res = spawnSync(
    process.execPath,
    ['--import', preloadPath, TARGET_SCRIPT_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
    },
  )
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /OK — no bundled-dist/)
})

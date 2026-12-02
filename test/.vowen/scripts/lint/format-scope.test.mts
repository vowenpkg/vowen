import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface GitCall {
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  distributedIgnoresOverride: string[] | undefined
  gitCalls: GitCall[]
  gitResult: { status: number | null; stdout: string | Buffer | undefined }
  payloadDirs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.formatScopeMocks')
const mockState: MockState = {
  distributedIgnoresOverride: undefined,
  gitCalls: [],
  gitResult: { status: 0, stdout: '' },
  payloadDirs: ['.vowen/scripts'],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realDistributedIgnoresUrl = new URL(
  '../../../../.vowen/scripts/lint/distributed-test-ignores.mts',
  import.meta.url,
).href
const realTemplatePayloadUrl = new URL(
  '../../../../.vowen/scripts/pack/template-payload-scope.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fs-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.formatScopeMocks')]
          export function gitSync(args, options = {}) {
            state.gitCalls.push({ args, options })
            return state.gitResult
          }
        `,
      }
    }
    if (url === 'mock:fs-template-payload') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { TEMPLATE_PAYLOAD_IGNORES } from ${JSON.stringify(realTemplatePayloadUrl)}
          const state = globalThis[Symbol.for('vowen.test.formatScopeMocks')]
          export { TEMPLATE_PAYLOAD_IGNORES }
          export function templatePayloadLintPaths() {
            return [...state.payloadDirs]
          }
        `,
      }
    }
    if (url === 'mock:fs-distributed-ignores') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { readDistributedTestIgnores as realRead } from ${JSON.stringify(realDistributedIgnoresUrl)}
          const state = globalThis[Symbol.for('vowen.test.formatScopeMocks')]
          export function readDistributedTestIgnores(repoRoot) {
            if (state.distributedIgnoresOverride !== undefined) {
              return [...state.distributedIgnoresOverride]
            }
            return realRead(repoRoot)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/lint/format-scope.mts')) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:fs-git-exec' }
      }
      if (specifier === '../pack/template-payload-scope.mts') {
        return { shortCircuit: true, url: 'mock:fs-template-payload' }
      }
      if (specifier === './distributed-test-ignores.mts') {
        return { shortCircuit: true, url: 'mock:fs-distributed-ignores' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  VOWEN_IGNORE_PATH,
  buildOxfmtArgs,
  buildOxfmtPayloadArgs,
  filterFormatIgnored,
  getAllFiles,
  getModifiedFiles,
  getRangeFiles,
  getStagedFiles,
  ignoreGlobToRegExp,
  isGeneratedHookArtifact,
  isNeverGated,
  parseIgnoreGlobs,
  parseNulDelimitedPaths,
  pickConfig,
  pickIgnorePath,
  pickPayloadIgnorePath,
} = await import('../../../../.vowen/scripts/lint/format-scope.mts')

const generatedTempDirs = new Set<string>()

test.after(() => {
  for (const dir of generatedTempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.distributedIgnoresOverride = undefined
  mockState.gitCalls = []
  mockState.gitResult = { status: 0, stdout: '' }
  mockState.payloadDirs = ['.vowen/scripts']
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-format-scope-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('pickConfig resolves repo overlay, vowen config, source config, and default fallback', t => {
  assert.equal(pickConfig('oxfmtrc.json'), '.config/oxfmtrc.json')

  const cwd = makeTempDir(t)
  const vowenDir = path.join(cwd, '.config', 'vowen')
  const repoDir = path.join(cwd, '.config', 'repo')
  const sourcePath = path.join(cwd, '.config', 'oxfmtrc.json')
  const vowenPath = path.join(vowenDir, 'oxfmtrc.json')
  const repoPath = path.join(repoDir, 'oxfmtrc.json')

  // Neither exists -> falls back to .config/vowen/<basename>
  assert.equal(pickConfig('oxfmtrc.json', { cwd }), vowenPath)

  // Source config at .config/<basename>
  mkdirSync(path.join(cwd, '.config'), { recursive: true })
  writeFileSync(sourcePath, '{}\n')
  assert.equal(pickConfig('oxfmtrc.json', { cwd }), sourcePath)

  // Vowen config at .config/vowen/<basename> wins over source config
  mkdirSync(vowenDir, { recursive: true })
  writeFileSync(vowenPath, '{}\n')
  assert.equal(pickConfig('oxfmtrc.json', { cwd }), vowenPath)

  // Repo overlay at .config/repo/<basename> wins over everything
  mkdirSync(repoDir, { recursive: true })
  writeFileSync(repoPath, '{}\n')
  assert.equal(pickConfig('oxfmtrc.json', { cwd }), repoPath)
})

test('pickIgnorePath handles uncached cwd variations and caches cwd-less calls', t => {
  resetMocks()

  // 1. Explicit cwd with neither repo overlay nor distributed test ignores
  const plainCwd = makeTempDir(t)
  assert.equal(
    pickIgnorePath({ cwd: plainCwd }),
    path.join(plainCwd, VOWEN_IGNORE_PATH),
  )

  // 2. Explicit cwd with both vowen ignore and repo overlay
  const fullCwd = makeTempDir(t)
  mkdirSync(path.join(fullCwd, '.config', 'vowen'), { recursive: true })
  mkdirSync(path.join(fullCwd, '.config', 'repo'), { recursive: true })
  writeFileSync(path.join(fullCwd, VOWEN_IGNORE_PATH), '**/dist/**\n')
  writeFileSync(
    path.join(fullCwd, '.config', 'repo', '.prettierignore'),
    '**/vendor-custom/**\n',
  )
  const combinedFull = pickIgnorePath({ cwd: fullCwd })
  generatedTempDirs.add(path.dirname(combinedFull))
  const fullBody = readFileSync(combinedFull, 'utf8')
  assert.match(fullBody, /\*\*\/dist\/\*\*/)
  assert.match(fullBody, /\*\*\/vendor-custom\/\*\*/)

  // 3. Explicit cwd with repo overlay only (missing vowenIgnore hits read catch)
  const repoOnlyCwd = makeTempDir(t)
  mkdirSync(path.join(repoOnlyCwd, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(repoOnlyCwd, '.config', 'repo', '.prettierignore'),
    '**/only-repo/**\n',
  )
  const combinedRepoOnly = pickIgnorePath({ cwd: repoOnlyCwd })
  generatedTempDirs.add(path.dirname(combinedRepoOnly))
  assert.match(readFileSync(combinedRepoOnly, 'utf8'), /\*\*\/only-repo\/\*\*/)

  // 4. Explicit cwd with distributed test ignores only (missing repo overlay hits read catch)
  const distOnlyCwd = makeTempDir(t)
  mkdirSync(path.join(distOnlyCwd, '.config', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(distOnlyCwd, '.config', 'vowen', 'oxlintrc.json'),
    JSON.stringify({
      ignorePatterns: ['<vowen>', '**/test/distributed/**', '</vowen>'],
    }),
  )
  const combinedDistOnly = pickIgnorePath({ cwd: distOnlyCwd })
  generatedTempDirs.add(path.dirname(combinedDistOnly))
  assert.match(
    readFileSync(combinedDistOnly, 'utf8'),
    /\*\*\/test\/distributed\/\*\*/,
  )

  // 5. Cacheable (no cwd) creates combined ignore file and returns cached path on subsequent call
  mockState.distributedIgnoresOverride = ['**/test/cached-ignore/**']
  const firstCached = pickIgnorePath()
  generatedTempDirs.add(path.dirname(firstCached))
  assert.ok(existsSync(firstCached))
  assert.match(
    readFileSync(firstCached, 'utf8'),
    /\*\*\/test\/cached-ignore\/\*\*/,
  )
  mockState.distributedIgnoresOverride = ['**/test/should-not-recompute/**']
  const secondCached = pickIgnorePath()
  assert.equal(secondCached, firstCached)
})

test('pickPayloadIgnorePath creates ignore floor once and returns cached path', () => {
  const first = pickPayloadIgnorePath()
  generatedTempDirs.add(path.dirname(first))
  assert.ok(existsSync(first))
  const body = readFileSync(first, 'utf8')
  assert.match(body, /\*\*\/\*\.md/)
  assert.match(body, /\*\*\/\*\.mdx/)
  assert.equal(pickPayloadIgnorePath(), first)
})

test('buildOxfmtPayloadArgs returns undefined when no payload dirs exist and builds args otherwise', t => {
  resetMocks()
  mockState.payloadDirs = []
  assert.equal(buildOxfmtPayloadArgs(), undefined)

  const cwd = makeTempDir(t)
  mkdirSync(path.join(cwd, '.config', 'vowen'), { recursive: true })
  const vowenCfg = path.join(cwd, '.config', 'vowen', 'oxfmtrc.json')
  writeFileSync(vowenCfg, '{}\n')

  mockState.payloadDirs = ['.vowen/scripts', '.config']
  const writeArgs = buildOxfmtPayloadArgs({ cwd })
  assert.ok(writeArgs)
  assert.deepEqual(writeArgs.slice(0, 2), ['-c', vowenCfg])
  assert.equal(writeArgs[2], '--ignore-path')
  assert.ok(existsSync(writeArgs[3]!))
  generatedTempDirs.add(path.dirname(writeArgs[3]!))
  assert.equal(writeArgs[4], '--write')
  assert.equal(writeArgs[5], '--no-error-on-unmatched-pattern')
  assert.deepEqual(writeArgs.slice(6), ['.vowen/scripts', '.config'])

  const checkArgs = buildOxfmtPayloadArgs({ check: true, cwd })
  assert.ok(checkArgs)
  assert.equal(checkArgs[4], '--check')
})

test('buildOxfmtArgs always includes --ignore-path and handles default/explicit files and check mode', t => {
  resetMocks()
  const cwd = makeTempDir(t)
  mkdirSync(path.join(cwd, '.config', 'vowen'), { recursive: true })
  const cfg = path.join(cwd, '.config', 'vowen', 'oxfmtrc.json')
  writeFileSync(cfg, '{}\n')

  const defaultArgs = buildOxfmtArgs()
  assert.equal(defaultArgs[0], '-c')
  assert.equal(defaultArgs[2], '--ignore-path')
  assert.equal(defaultArgs[4], '--write')
  assert.equal(defaultArgs[5], '--no-error-on-unmatched-pattern')
  assert.deepEqual(defaultArgs.slice(6), ['.'])

  const emptyFilesArgs = buildOxfmtArgs({ cwd, files: [] })
  assert.equal(emptyFilesArgs[1], cfg)
  assert.equal(emptyFilesArgs[4], '--write')
  assert.deepEqual(emptyFilesArgs.slice(6), ['.'])

  const explicitArgs = buildOxfmtArgs({
    check: true,
    cwd,
    files: ['src/a.ts', 'src/b.ts'],
  })
  assert.equal(explicitArgs[4], '--check')
  assert.deepEqual(explicitArgs.slice(6), ['src/a.ts', 'src/b.ts'])
})

test('ignoreGlobToRegExp and parseIgnoreGlobs handle anchored globs, single wildcards, comments, and negations', () => {
  const anchored = ignoreGlobToRegExp('**/dist/**')
  assert.ok(anchored.test('dist/a.js'))
  assert.ok(anchored.test('packages/foo/dist/bar/baz.js'))
  assert.ok(!anchored.test('src/dist.ts'))

  const singleStar = ignoreGlobToRegExp('src/*.d.ts')
  assert.ok(singleStar.test('src/index.d.ts'))
  assert.ok(!singleStar.test('src/nested/index.d.ts'))
  assert.ok(!singleStar.test('src/indexXdts'))

  const doubleStarOnly = ignoreGlobToRegExp('**')
  assert.ok(doubleStarOnly.test('anything/at/all.mts'))

  assert.deepEqual(
    parseIgnoreGlobs(
      '# comment\r\n\r\n  **/dist/**  \n!**/dist/keep.js\n  **/*.log \n',
    ),
    ['**/dist/**', '**/*.log'],
  )
})

test('isGeneratedHookArtifact and isNeverGated classify generated, vendored, and authored paths', () => {
  assert.equal(
    isGeneratedHookArtifact('.claude\\hooks\\vowen\\_dist\\bundle.cjs'),
    true,
  )
  assert.equal(
    isGeneratedHookArtifact(
      '.claude/hooks/vowen/_shared/validators.generated.mts',
    ),
    true,
  )
  assert.equal(
    isGeneratedHookArtifact('.claude/hooks/vowen/_shared/helper.mts'),
    false,
  )
  assert.equal(isGeneratedHookArtifact('index.cjs'), false)

  const neverGatedPaths = [
    'src/foo.generated.mts',
    'template/generated/bar.ts',
    'tmp/scratch.ts',
    'packages/app/tmp/data.json',
    'bootstrap/vowen.mjs',
    'nested/bootstrap/vowen.mjs',
    'types/index.d.ts',
    'types/index.d.mts',
    'types/index.d.cts',
    '.claude/hooks/vowen/_dist/pack.cjs',
    '.claude/hooks/vowen/index.cjs',
    '.github/workflows/guard.lock.yml',
    '.opencode/plugins/vowen-guards.ts',
    '.config/vowen/oxlint.config.json',
    '.config/vowen/oxlintrc.json',
    '.config/vowen/oxfmtrc.json',
    'scripts/repo/commit-sync/manifest/vowen-files.json',
    'scripts/repo/bootstrap/seed-alpha.mts',
    'dist/out.js',
    '.cache/vowen/state.json',
  ]
  for (const p of neverGatedPaths) {
    assert.equal(isNeverGated(p), true, `expected never-gated: ${p}`)
  }

  assert.equal(isNeverGated('scripts/build/custom.ts'), false)
  assert.equal(isNeverGated('src/main.mts'), false)
})

test('filterFormatIgnored filters ignored, never-gated, and read-only mirrors while keeping template/ and negated files', t => {
  resetMocks()

  const cwd = makeTempDir(t)
  mkdirSync(path.join(cwd, '.config', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(cwd, VOWEN_IGNORE_PATH),
    [
      '# comment line',
      '',
      '**/ignored-dir/**',
      '!**/ignored-dir/keep.ts',
      '**/explicitly-ignored.ts',
    ].join('\n'),
  )

  // Read-only mirror outside repo root exercises accessSync W_OK check
  const roDir = makeTempDir(t)
  const roFile = path.join(roDir, 'mirror.ts')
  const rwFile = path.join(roDir, 'writable.ts')
  writeFileSync(roFile, 'export const a = 1\n')
  writeFileSync(rwFile, 'export const b = 2\n')
  chmodSync(roFile, 0o444)
  t.after(() => {
    if (existsSync(roFile)) {
      chmodSync(roFile, 0o644)
    }
  })

  const filtered = filterFormatIgnored(
    [
      'dist/bundle.js',
      'template/base/universal/ignored-dir/file.ts',
      'template/generated/skip.ts',
      'ignored-dir/drop.ts',
      'ignored-dir/keep.ts',
      'sub/explicitly-ignored.ts',
      'src/ok.ts',
      roFile,
      rwFile,
    ],
    { cwd },
  )

  assert.deepEqual(filtered, [
    'template/base/universal/ignored-dir/file.ts',
    'ignored-dir/keep.ts',
    'src/ok.ts',
    rwFile,
  ])

  // Fallback when ignore file cannot be read (missing .config/vowen/.prettierignore)
  const missingIgnoreCwd = makeTempDir(t)
  const fallback = filterFormatIgnored(
    ['dist/bundle.js', 'src/ok.ts', roFile, rwFile],
    { cwd: missingIgnoreCwd },
  )
  assert.deepEqual(fallback, ['src/ok.ts', rwFile])
})

test('git scope helpers parse nul/line output and fail open or throw as specified', () => {
  resetMocks()

  assert.deepEqual(parseNulDelimitedPaths('a.ts\0\0b/c.mts\0'), [
    'a.ts',
    'b/c.mts',
  ])

  mockState.gitResult = { status: 0, stdout: 'a.ts\0b.ts\0' }
  assert.deepEqual(getAllFiles({ cwd: '/tmp/repo' }), ['a.ts', 'b.ts'])
  assert.deepEqual(mockState.gitCalls.at(-1), {
    args: ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    options: { cwd: '/tmp/repo' },
  })

  // Default options omitted
  assert.deepEqual(getAllFiles(), ['a.ts', 'b.ts'])
  assert.deepEqual(mockState.gitCalls.at(-1)?.options, {})

  mockState.gitResult = { status: 1, stdout: '' }
  assert.throws(() => getAllFiles(), /Cannot list lint scope/)

  mockState.gitResult = { status: 0, stdout: Buffer.from('a.ts\0') }
  assert.throws(() => getAllFiles(), /Cannot list lint scope/)

  mockState.gitResult = { status: 0, stdout: '  one.ts \n\n two.mts\r\n' }
  assert.deepEqual(getStagedFiles({ cwd: '/tmp/repo' }), ['one.ts', 'two.mts'])
  assert.deepEqual(mockState.gitCalls.at(-1)?.args, [
    'diff',
    '--cached',
    '--name-only',
    '--diff-filter=ACMR',
  ])

  assert.deepEqual(getModifiedFiles(), ['one.ts', 'two.mts'])
  assert.deepEqual(mockState.gitCalls.at(-1)?.args, [
    'diff',
    '--name-only',
    '--diff-filter=ACMR',
    'HEAD',
  ])

  assert.deepEqual(getRangeFiles('origin/main..HEAD'), ['one.ts', 'two.mts'])
  assert.deepEqual(mockState.gitCalls.at(-1)?.args, [
    'diff',
    '--name-only',
    '--diff-filter=ACMR',
    'origin/main..HEAD',
  ])

  mockState.gitResult = { status: 128, stdout: '' }
  assert.deepEqual(getStagedFiles(), [])
  mockState.gitResult = { status: 0, stdout: undefined }
  assert.deepEqual(getModifiedFiles(), [])
})

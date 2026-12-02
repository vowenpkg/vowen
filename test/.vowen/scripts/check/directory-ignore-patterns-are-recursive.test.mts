import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface DirectoryIgnoreMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/directory-ignore-patterns-are-recursive.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for(
  'vowen.test.directoryIgnorePatternsAreRecursive.mocks',
)

const baseTempDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-dir-ignore-test-'),
)

const mockState: DirectoryIgnoreMockState = {
  debugCalls: [],
  errors: [],
  isMain: true,
  logs: [],
  repoRoot: baseTempDir,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.directoryIgnorePatternsAreRecursive.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => { REPO_ROOT = value }
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.directoryIgnorePatternsAreRecursive.mocks')]
export function debugNs(ns, ...args) {
  state.debugCalls.push({ ns, args })
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.directoryIgnorePatternsAreRecursive.mocks')]
export function getScriptArgs(options = {}) {
  return options.argv ?? state.scriptArgs
}
export function getScriptLogger() {
  return {
    info: msg => state.logs.push(String(msg)),
    log: msg => state.logs.push(String(msg)),
    warn: msg => state.errors.push(String(msg)),
    error: msg => state.errors.push(String(msg)),
    fail: msg => state.errors.push(String(msg)),
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.directoryIgnorePatternsAreRecursive.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.directoryIgnorePatternsAreRecursive.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/directory-ignore-patterns-are-recursive.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(baseTempDir, { force: true, recursive: true })
})

function setMockRepoRoot(root: string): void {
  mockState.repoRoot = root
  const setter = (
    mockState as DirectoryIgnoreMockState & {
      setRepoRoot?: (value: string) => void
    }
  ).setRepoRoot
  setter?.(root)
}

describe('directory-ignore-patterns-are-recursive', () => {
  beforeEach(() => {
    mockState.debugCalls = []
    mockState.errors = []
    mockState.logs = []
    mockState.scriptArgs = []
    setMockRepoRoot(baseTempDir)
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(
      entry.meta.describe,
      'checks that positive directory ignores cover explicitly supplied descendant files',
    )
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--fix/)
  })

  it('rewrites positive directory ignores and ignores globs, negations, files, and nested arrays', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dir-ignore-rw-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))

    mkdirSync(path.join(root, 'custom-dir'), { recursive: true })
    writeFileSync(path.join(root, 'plain-file.txt'), 'hello\n')

    const content = JSON.stringify(
      {
        $schema: 'https://example.com/schema.json',
        nested: {
          ignorePatterns: ['dist', 'custom-dir'],
        },
        overrides: [
          {
            ignorePatterns: ['dist'],
          },
        ],
        ignorePatterns: [
          'dist',
          'custom-dir',
          'custom-dir/',
          '**/coverage',
          './.cache',
          '/build-dir/',
          ' dist ',
          '!dist',
          'dist\\sub',
          '',
          './',
          '/',
          '**/',
          '//abs-dir',
          'dist/**',
          '*.log',
          'a[0]',
          '{a,b}',
          '.',
          '..',
          'foo/../bar',
          'foo/./bar',
          'plain-file.txt',
          'unknown-dir',
          'quoted"dir/',
        ],
        trailing: ['a', 'b'],
      },
      null,
      2,
    )

    const result = mod.rewriteDirectoryIgnores({ content, root })
    assert.deepEqual(result.findings, [
      { index: 0, pattern: 'dist', replacement: 'dist/**' },
      { index: 1, pattern: 'custom-dir', replacement: 'custom-dir/**' },
      { index: 2, pattern: 'custom-dir/', replacement: 'custom-dir/**' },
      { index: 3, pattern: '**/coverage', replacement: '**/coverage/**' },
      { index: 4, pattern: './.cache', replacement: './.cache/**' },
      { index: 5, pattern: '/build-dir/', replacement: '/build-dir/**' },
      {
        index: 24,
        pattern: 'quoted"dir/',
        replacement: 'quoted"dir/**',
      },
    ])

    const parsed = JSON.parse(result.content) as {
      ignorePatterns: string[]
      nested: { ignorePatterns: string[] }
      overrides: Array<{ ignorePatterns: string[] }>
    }
    assert.deepEqual(parsed.nested.ignorePatterns, ['dist', 'custom-dir'])
    assert.deepEqual(parsed.overrides[0]!.ignorePatterns, ['dist'])
    assert.equal(parsed.ignorePatterns[0], 'dist/**')
    assert.equal(parsed.ignorePatterns[1], 'custom-dir/**')
    assert.equal(parsed.ignorePatterns[2], 'custom-dir/**')
    assert.equal(parsed.ignorePatterns[3], '**/coverage/**')
    assert.equal(parsed.ignorePatterns[4], './.cache/**')
    assert.equal(parsed.ignorePatterns[5], '/build-dir/**')
    assert.equal(parsed.ignorePatterns[24], 'quoted"dir/**')
  })

  it('returns empty findings when root has no ignorePatterns and rejects invalid configs', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dir-ignore-val-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))

    const withoutPatterns = mod.rewriteDirectoryIgnores({
      content: JSON.stringify({ rules: {} }),
      root,
    })
    assert.deepEqual(withoutPatterns.findings, [])

    assert.throws(
      () => mod.rewriteDirectoryIgnores({ content: '[]', root }),
      /Expected a JSON config object/,
    )
    assert.throws(
      () => mod.rewriteDirectoryIgnores({ content: 'null', root }),
      /Expected a JSON config object/,
    )
    assert.throws(
      () =>
        mod.rewriteDirectoryIgnores({
          content: JSON.stringify({ ignorePatterns: 'dist' }),
          root,
        }),
      /Expected root ignorePatterns to be an array of strings/,
    )
    assert.throws(
      () =>
        mod.rewriteDirectoryIgnores({
          content: JSON.stringify({ ignorePatterns: ['dist', 123] }),
          root,
        }),
      /Expected root ignorePatterns to be an array of strings/,
    )
  })

  it('scans configs, fixes mirror-locked configs, and collects parse errors', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dir-ignore-scan-'))
    t.after(() => {
      try {
        chmodSync(path.join(root, '.config', 'oxlintrc.json'), 0o644)
      } catch {}
      rmSync(root, { force: true, recursive: true })
    })

    mkdirSync(path.join(root, '.config', 'repo'), { recursive: true })
    const oxlintPath = path.join(root, '.config', 'oxlintrc.json')
    const cleanFmtPath = path.join(root, '.config', 'oxfmtrc.json')
    const brokenPath = path.join(root, '.config', 'repo', 'oxlintrc.json')

    writeFileSync(
      oxlintPath,
      `${JSON.stringify({ ignorePatterns: ['dist', 'node_modules/'] }, null, 2)}\n`,
    )
    chmodSync(oxlintPath, 0o444)

    writeFileSync(
      cleanFmtPath,
      `${JSON.stringify({ ignorePatterns: ['dist/**'] }, null, 2)}\n`,
    )
    writeFileSync(brokenPath, '{ invalid json')

    const dryRun = mod.scanDirectoryIgnores({ root })
    assert.equal(dryRun.configs, 3)
    assert.equal(dryRun.findings.length, 2)
    assert.equal(dryRun.errors.length, 1)
    assert.equal(dryRun.errors[0]!.config, '.config/repo/oxlintrc.json')

    // Remove the broken file and verify --fix rewrites the read-only config.
    rmSync(brokenPath)
    const fixed = mod.scanDirectoryIgnores({ fix: true, root })
    assert.equal(fixed.configs, 2)
    assert.equal(fixed.errors.length, 0)
    assert.equal(fixed.findings.length, 2)

    chmodSync(oxlintPath, 0o644)
    const updated = JSON.parse(readFileSync(oxlintPath, 'utf8')) as {
      ignorePatterns: string[]
    }
    assert.deepEqual(updated.ignorePatterns, ['dist/**', 'node_modules/**'])

    // Second pass with fix: true has nothing to rewrite.
    const alreadyClean = mod.scanDirectoryIgnores({ fix: true, root })
    assert.equal(alreadyClean.findings.length, 0)
  })

  it('main handles missing root, scan errors, findings, fix mode, quiet mode, and runMain callback', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dir-ignore-main-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))

    // Missing root directory.
    assert.equal(
      mod.main({ args: ['--root', path.join(root, 'missing')], root }),
      1,
    )
    assert.match(mockState.errors[0]!, /Cannot inspect directory ignores/)

    // Regular file passed as root.
    const fileRoot = path.join(root, 'file.txt')
    writeFileSync(fileRoot, 'not a dir\n')
    mockState.errors = []
    assert.equal(mod.main({ args: ['--root', 'file.txt'], root }), 1)
    assert.match(mockState.errors[0]!, /Cannot inspect directory ignores/)

    // Scan error + finding.
    mkdirSync(path.join(root, '.config', 'repo'), { recursive: true })
    const oxlintPath = path.join(root, '.config', 'oxlintrc.json')
    const badPath = path.join(root, '.config', 'repo', 'oxfmtrc.json')
    writeFileSync(
      oxlintPath,
      JSON.stringify({ ignorePatterns: ['dist'] }, null, 2),
    )
    writeFileSync(badPath, '[1, 2, 3]')

    mockState.errors = []
    assert.equal(mod.main({ args: [], root }), 1)
    assert.equal(mockState.errors.length, 2)
    assert.match(mockState.errors[0]!, /Expected a JSON config object/)
    assert.match(
      mockState.errors[1]!,
      /Directory ignore does not cover descendants/,
    )

    // Remove bad file, run --fix without --quiet -> logs debugNs and returns 0.
    rmSync(badPath)
    mockState.errors = []
    mockState.debugCalls = []
    assert.equal(mod.main({ args: ['--fix'], root }), 0)
    assert.equal(mockState.errors.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /with 1 pattern\(s\) fixed/,
    )

    // Clean pass with --quiet suppresses debugNs.
    mockState.debugCalls = []
    assert.equal(mod.main({ args: ['--quiet'], root }), 0)
    assert.equal(mockState.debugCalls.length, 0)

    // Invoke via runMain callback using mocked REPO_ROOT and scriptArgs.
    setMockRepoRoot(root)
    mockState.scriptArgs = []
    mockState.debugCalls = []
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /with 0 pattern\(s\) fixed/,
    )
  })

  it('CLI supports --describe, --help, and --root on a clean temp repo', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-dir-ignore-cli-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))

    const describeRes = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    assert.match(describeRes.stdout, /positive directory ignores/)

    const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /--fix/)

    const runRes = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--root', root, '--quiet'],
      { encoding: 'utf8' },
    )
    assert.equal(runRes.status, 0, runRes.stderr)
  })
})

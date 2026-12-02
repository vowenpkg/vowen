import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface DisclosureMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  groupDepth: number
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/disclosure-content-is-grounded.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.disclosureContentIsGrounded.mocks')

const baseTempDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-disclosure-test-'),
)

const mockState: DisclosureMockState = {
  debugCalls: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  logs: [],
  repoRoot: baseTempDir,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.disclosureContentIsGrounded.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => { REPO_ROOT = value }
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.disclosureContentIsGrounded.mocks')]
export function debugNs(ns, ...args) {
  state.debugCalls.push({ ns, args })
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.disclosureContentIsGrounded.mocks')]
export function getScriptLogger() {
  return {
    info: msg => state.logs.push(String(msg)),
    log: msg => state.logs.push(String(msg)),
    warn: msg => state.fails.push(String(msg)),
    error: msg => state.fails.push(String(msg)),
    fail: msg => state.fails.push(String(msg)),
    group: () => { state.groupDepth += 1 },
    groupEnd: () => { state.groupDepth -= 1 },
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.disclosureContentIsGrounded.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.disclosureContentIsGrounded.mocks')]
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
  await import('../../../../.vowen/scripts/check/disclosure-content-is-grounded.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(baseTempDir, { force: true, recursive: true })
})

function setMockRepoRoot(root: string): void {
  mockState.repoRoot = root
  const setter = (
    mockState as DisclosureMockState & {
      setRepoRoot?: (value: string) => void
    }
  ).setRepoRoot
  setter?.(root)
}

function writeVowenConfig(root: string, packages: string[]): void {
  mkdirSync(path.join(root, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(root, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ contentPolicy: { packages } }, null, 2),
  )
}

describe('disclosure-content-is-grounded', () => {
  beforeEach(() => {
    mockState.debugCalls = []
    mockState.fails = []
    mockState.groupDepth = 0
    mockState.logs = []
    setMockRepoRoot(baseTempDir)
    process.exitCode = undefined
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(
      entry.meta.describe,
      'checks DISCLOSURE files state only what the manifest beside them proves',
    )
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)
  })

  it('normalizes repository URLs from string and object forms', () => {
    assert.equal(mod.repositoryHttpsUrl({}), undefined)
    assert.equal(mod.repositoryHttpsUrl({ repository: '' }), undefined)
    assert.equal(mod.repositoryHttpsUrl({ repository: {} }), undefined)
    assert.equal(
      mod.repositoryHttpsUrl({
        repository: 'git+https://github.com/example/pkg.git',
      }),
      'https://github.com/example/pkg',
    )
    assert.equal(
      mod.repositoryHttpsUrl({
        repository: { url: 'git://github.com/example/pkg.git' },
      }),
      'https://github.com/example/pkg',
    )
    assert.equal(
      mod.repositoryHttpsUrl({
        repository: { url: 'https://github.com/example/pkg' },
      }),
      'https://github.com/example/pkg',
    )
  })

  it('audits bin, name, repo, sentry, and required sections', () => {
    // Fully grounded package with object bin and Sentry optionalDependency.
    const cleanIssues = mod.auditDisclosureContent(
      {
        bin: { 'my-cli': './bin/cli.js', 'my-helper': './bin/helper.js' },
        name: '@scope/my-pkg',
        optionalDependencies: { '@sentry/node': '^8.0.0' },
        repository: 'git+https://github.com/example/my-pkg.git',
      },
      [
        'Package @scope/my-pkg provides dual-use functionality via my-cli and my-helper.',
        'Intended legitimate use: local diagnostics with optional Sentry error reporting.',
        'Source: https://github.com/example/my-pkg',
      ].join('\n'),
    )
    assert.deepEqual(cleanIssues, [])

    // String bin uses package name when present, or empty string when absent.
    const stringBinMissing = mod.auditDisclosureContent(
      {
        bin: './bin/cli.js',
        dependencies: { '@sentry/cli': '^2.0.0' },
        name: 'solo-tool',
        repository: { url: 'https://github.com/example/solo' },
      },
      'No matching claims here.',
    )
    assert.equal(stringBinMissing.length, 6)
    assert.match(stringBinMissing[0]!, /^BIN-GROUNDED/)
    assert.match(stringBinMissing[1]!, /^NAME-GROUNDED/)
    assert.match(stringBinMissing[2]!, /^REPO-GROUNDED/)
    assert.match(stringBinMissing[3]!, /^SENTRY-GROUNDED/)
    assert.match(stringBinMissing[4]!, /^SECTIONS/)
    assert.match(stringBinMissing[5]!, /^SECTIONS/)

    // String bin without manifest.name produces no BIN-GROUNDED or NAME-GROUNDED issue.
    const minimal = mod.auditDisclosureContent(
      { bin: './bin/unnamed.js' },
      'Dual-use notice.\nIntended legitimate use: testing.',
    )
    assert.deepEqual(minimal, [])
  })

  it('main returns 0 when all declared disclosures are grounded and honors --quiet', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-disclosure-pass-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    setMockRepoRoot(root)

    writeVowenConfig(root, [
      '',
      'packages/missing-manifest',
      'packages/missing-disclosure',
      'packages/valid',
    ])

    mkdirSync(path.join(root, 'packages', 'missing-manifest'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages', 'missing-manifest', 'DISCLOSURE'),
      'dual-use\nintended legitimate use\n',
    )

    mkdirSync(path.join(root, 'packages', 'missing-disclosure'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages', 'missing-disclosure', 'package.json'),
      JSON.stringify({ name: 'missing-disclosure' }),
    )

    mkdirSync(path.join(root, 'packages', 'valid'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages', 'valid', 'package.json'),
      JSON.stringify({
        bin: { 'valid-bin': './cli.js' },
        name: 'valid-pkg',
        repository: 'https://github.com/example/valid-pkg',
      }),
    )
    writeFileSync(
      path.join(root, 'packages', 'valid', 'DISCLOSURE'),
      'valid-pkg dual-use tool valid-bin at https://github.com/example/valid-pkg.\nIntended legitimate use: local inspection.\n',
    )

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    process.argv = ['node', SCRIPT_PATH]
    const code = await mockState.runMainCalls[0]!.fn()
    assert.equal(code, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.fails.length, 0)

    mockState.debugCalls = []
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    const quietCode = await mod.main()
    assert.equal(quietCode, 0)
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('main reports ungrounded findings, sets exitCode=1, and returns 1', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-disclosure-fail-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    setMockRepoRoot(root)

    writeVowenConfig(root, ['packages/bad'])
    mkdirSync(path.join(root, 'packages', 'bad'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages', 'bad', 'package.json'),
      JSON.stringify({
        bin: { 'secret-bin': './bin.js' },
        name: 'bad-pkg',
      }),
    )
    writeFileSync(
      path.join(root, 'packages', 'bad', 'DISCLOSURE'),
      'Incomplete disclosure text.\n',
    )

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = undefined
    })

    process.argv = ['node', SCRIPT_PATH]
    const code = await mod.main()
    assert.equal(code, 1)
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.match(mockState.fails[0]!, /1 DISCLOSURE file\(s\)/)
    assert.equal(mockState.fails[1], 'packages/bad')
    assert.ok(mockState.fails.some(msg => msg.startsWith('BIN-GROUNDED')))
    assert.ok(mockState.logs.some(msg => msg.startsWith('Fix: rewrite')))
  })

  it('CLI supports --describe and --help', () => {
    const describeRes = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    assert.match(describeRes.stdout, /DISCLOSURE files/)

    const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /--quiet/)
  })
})

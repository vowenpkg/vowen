import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/dual-use-declarations-are-complete.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const CHILD_PROCESS_URL = new URL(
  '../../../../.vowen/scripts/process/child-process.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-dual-use-suite-'))

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface MockState {
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  spawnSyncResult: { status: number; stdout: string | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.dualUseMocks')
const mockState: MockState = {
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
  spawnSyncResult: { status: 0, stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?dual-use-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dualUseMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dualUseMocks')]
          export function spawnSync() {
            return state.spawnSyncResult
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dualUseMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dualUseMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === CHILD_PROCESS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { checkRoot, declaredRoots, findViolations, trackedManifests } =
  await import('../../../../.vowen/scripts/check/dual-use-declarations-are-complete.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

const VALID_DISCLOSURE = [
  'This package provides dual-use capabilities for security auditing and network analysis.',
  'Its intended legitimate use is automated vulnerability verification and authorized CI inspection',
  'across developer-controlled repositories and staging environments.',
].join(' ')

function writeVowenConfig(rootDir: string, payload: unknown): void {
  const cfgPath = path.join(rootDir, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(cfgPath), { recursive: true })
  writeFileSync(
    cfgPath,
    typeof payload === 'string' ? payload : JSON.stringify(payload),
    'utf8',
  )
}

describe('dual-use-declarations-are-complete', () => {
  const originalExitCode = process.exitCode
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    process.exitCode = originalExitCode
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
    mockState.logs.length = 0
    mockState.spawnSyncResult = { status: 0, stdout: '' }
  })

  it('reads declaredRoots from .config/repo/vowen.json and handles missing or invalid shapes', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dual-use-cfg-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(declaredRoots(dir), [])

    writeVowenConfig(dir, '{broken')
    assert.deepEqual(declaredRoots(dir), [])

    writeVowenConfig(dir, {})
    assert.deepEqual(declaredRoots(dir), [])

    writeVowenConfig(dir, { contentPolicy: { packages: 'invalid' } })
    assert.deepEqual(declaredRoots(dir), [])

    writeVowenConfig(dir, { contentPolicy: { packages: ['.', 'packages/a'] } })
    assert.deepEqual(declaredRoots(dir), ['.', 'packages/a'])
  })

  it('parses trackedManifests from git ls-files output and handles errors', () => {
    mockState.spawnSyncResult = { status: 1, stdout: 'package.json\n' }
    assert.deepEqual(trackedManifests(tmpRoot), [])

    mockState.spawnSyncResult = { status: 0, stdout: undefined }
    assert.deepEqual(trackedManifests(tmpRoot), [])

    mockState.spawnSyncResult = {
      status: 0,
      stdout:
        'package.json\r\n  packages/a/package.json  \nnode_modules/pkg/package.json\n\n',
    }
    assert.deepEqual(trackedManifests(tmpRoot), [
      'package.json',
      'packages/a/package.json',
    ])
  })

  it('checks individual package roots for manifest, DISCLOSURE, and files allowlist compliance', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dual-use-root-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    // Missing package.json
    const missing = checkRoot(dir, 'packages/missing')
    assert.equal(missing.length, 1)
    assert.match(missing[0]!.where, /package\.json missing or unreadable/)

    // Unreadable/invalid package.json
    const invalidDir = path.join(dir, 'packages/invalid')
    mkdirSync(invalidDir, { recursive: true })
    writeFileSync(path.join(invalidDir, 'package.json'), '{bad', 'utf8')
    assert.equal(checkRoot(dir, 'packages/invalid').length, 1)

    // Missing class, missing DISCLOSURE, missing from files allowlist
    const incompleteDir = path.join(dir, 'packages/incomplete')
    mkdirSync(incompleteDir, { recursive: true })
    writeFileSync(
      path.join(incompleteDir, 'package.json'),
      JSON.stringify({ files: ['dist'], name: 'incomplete' }),
      'utf8',
    )
    const incompleteViolations = checkRoot(dir, 'packages/incomplete')
    assert.equal(incompleteViolations.length, 3)
    assert.match(
      incompleteViolations[0]!.where,
      /contentPolicy\.class is not "dual-use"/,
    )
    assert.match(incompleteViolations[1]!.where, /DISCLOSURE: missing/)
    assert.match(incompleteViolations[2]!.where, /files omits DISCLOSURE/)

    // Thin DISCLOSURE (too short or missing keywords)
    writeFileSync(
      path.join(incompleteDir, 'DISCLOSURE'),
      'dual-use legitimate',
      'utf8',
    )
    const thinShort = checkRoot(dir, 'packages/incomplete')
    assert.ok(thinShort.some(v => v.where.includes('too thin')))

    writeFileSync(
      path.join(incompleteDir, 'DISCLOSURE'),
      'x'.repeat(220),
      'utf8',
    )
    const thinKeywords = checkRoot(dir, 'packages/incomplete')
    assert.ok(thinKeywords.some(v => v.where.includes('too thin')))

    // Valid publishable package
    const validDir = path.join(dir, 'packages/valid')
    mkdirSync(validDir, { recursive: true })
    writeFileSync(
      path.join(validDir, 'package.json'),
      JSON.stringify({
        contentPolicy: { class: 'dual-use' },
        files: ['dist', 'DISCLOSURE'],
      }),
      'utf8',
    )
    writeFileSync(path.join(validDir, 'DISCLOSURE'), VALID_DISCLOSURE, 'utf8')
    assert.deepEqual(checkRoot(dir, 'packages/valid'), [])

    // Valid private package even when files omits DISCLOSURE
    const privateDir = path.join(dir, 'packages/priv')
    mkdirSync(privateDir, { recursive: true })
    writeFileSync(
      path.join(privateDir, 'package.json'),
      JSON.stringify({
        contentPolicy: { class: 'dual-use' },
        files: ['dist'],
        private: true,
      }),
      'utf8',
    )
    writeFileSync(path.join(privateDir, 'DISCLOSURE'), VALID_DISCLOSURE, 'utf8')
    assert.deepEqual(checkRoot(dir, 'packages/priv'), [])
  })

  it('finds forward and reverse-direction violations across declared and tracked manifests', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dual-use-all-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    writeVowenConfig(dir, {
      contentPolicy: { packages: ['.', 'packages/ok'] },
    })

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ contentPolicy: { class: 'dual-use' }, private: true }),
      'utf8',
    )
    writeFileSync(path.join(dir, 'DISCLOSURE'), VALID_DISCLOSURE, 'utf8')

    mkdirSync(path.join(dir, 'packages/ok'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages/ok/package.json'),
      JSON.stringify({
        contentPolicy: { class: 'dual-use' },
        files: ['DISCLOSURE'],
      }),
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'packages/ok/DISCLOSURE'),
      VALID_DISCLOSURE,
      'utf8',
    )

    mkdirSync(path.join(dir, 'packages/normal'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages/normal/package.json'),
      JSON.stringify({ name: 'normal' }),
      'utf8',
    )

    mkdirSync(path.join(dir, 'packages/drift'), { recursive: true })
    writeFileSync(
      path.join(dir, 'packages/drift/package.json'),
      JSON.stringify({ contentPolicy: { class: 'dual-use' } }),
      'utf8',
    )

    mockState.spawnSyncResult = {
      status: 0,
      stdout: [
        'package.json',
        'packages/ok/package.json',
        'packages/normal/package.json',
        'packages/absent/package.json',
        'packages/drift/package.json',
      ].join('\n'),
    }

    const violations = findViolations(dir)
    assert.equal(violations.length, 1)
    assert.match(
      violations[0]!.where,
      /packages\/drift\/package\.json: declares dual-use/,
    )
  })

  it('executes main() via entrypoint wrapper for both clean and failing repos', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    rmSync(path.join(tmpRoot, '.config'), { force: true, recursive: true })
    mockState.spawnSyncResult = { status: 0, stdout: '' }
    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugCalls: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugCalls.push(args)
    })

    process.exitCode = 0
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 1)
    assert.match(
      String(debugCalls[0]?.[0]),
      /Dual-use declarations are complete/,
    )
    assert.deepEqual(mockState.logs, [])

    writeVowenConfig(tmpRoot, { contentPolicy: { packages: ['packages/bad'] } })
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs[0]?.level, 'fail')
    assert.ok(
      mockState.logs.some(
        entry =>
          entry.level === 'log' &&
          entry.message.includes(
            'Policy: https://docs.npmjs.com/policies/dual-use',
          ),
      ),
    )
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /dual-use-declarations-are-complete\.mts/)
  })
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitInvocation {
  args: readonly string[]
  options: Record<string, unknown>
}

interface GitResponse {
  status: number | null
  stdout: string | Buffer
}

interface PrefixMockState {
  gitCalls: GitInvocation[]
  gitHandler: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => GitResponse
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.filenamePrefixesAreGrouped')
const state: PrefixMockState = {
  gitCalls: [],
  gitHandler: () => ({ status: 0, stdout: '' }),
  isMain: true,
  logs: [],
  repoRoot: '/tmp/vowen-prefix-repo',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/filename-prefixes-are-grouped.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:filename-prefix-utils' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:filename-prefix-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:filename-prefix-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:filename-prefix-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:filename-prefix-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:filename-prefix-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            getDefaultFormatting,
            stringifyWithFormatting,
          } from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS_DIR, 'check/_shared/utils.mts')).href)}
          const s = globalThis[Symbol.for('vowen.test.filenamePrefixesAreGrouped')]
          export function getDefaultLogger() {
            return {
              log: msg => s.logs.push(msg),
              error: msg => s.logs.push(msg),
              fail: msg => s.logs.push(msg),
              warn: msg => s.logs.push(msg),
              step: msg => s.logs.push(msg),
              substep: msg => s.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:filename-prefix-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.filenamePrefixesAreGrouped')]
          export function gitSync(args, options = {}) {
            s.gitCalls.push({ args, options })
            return s.gitHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:filename-prefix-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.filenamePrefixesAreGrouped')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:filename-prefix-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.filenamePrefixesAreGrouped')].isMain
          }
        `,
      }
    }
    if (url === 'mock:filename-prefix-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.filenamePrefixesAreGrouped')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { inspectFilenamePrefixes, main } =
  await import('../../../../.vowen/scripts/check/filename-prefixes-are-grouped.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-filename-prefix-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeEventFile(dir: string, name: string, content: string): string {
  mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, name)
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

function resolveRevResponse(
  revs: Record<string, string | undefined> | undefined,
  refSpec: string,
): GitResponse {
  const ref = refSpec.replace(/\^\{commit\}$/, '')
  const sha = revs?.[ref]
  return sha ? { status: 0, stdout: `${sha}\n` } : { status: 1, stdout: '' }
}

function resolveLineResponse(value: string | undefined): GitResponse {
  return value ? { status: 0, stdout: `${value}\n` } : { status: 1, stdout: '' }
}

function buildGitHandler(config: {
  cachedFiles?: string[]
  deletedFiles?: string[]
  mergeBase?: Record<string, string | undefined>
  porcelain?: string
  revs?: Record<string, string | undefined>
  symbolicRef?: string | undefined
  trees?: Record<string, string[]>
}): (args: readonly string[]) => GitResponse {
  const handlers: Record<string, (args: readonly string[]) => GitResponse> = {
    'ls-files': args => ({
      status: 0,
      stdout: (args.includes('--deleted')
        ? (config.deletedFiles ?? [])
        : (config.cachedFiles ?? [])
      ).join('\0'),
    }),
    'ls-tree': args => ({
      status: 0,
      stdout: (config.trees?.[args[args.length - 1]!] ?? []).join('\0'),
    }),
    'rev-parse': args =>
      resolveRevResponse(config.revs, args[args.length - 1]!),
    'merge-base': args => resolveLineResponse(config.mergeBase?.[args[2]!]),
    status: () => ({ status: 0, stdout: config.porcelain ?? '' }),
    'symbolic-ref': () => resolveLineResponse(config.symbolicRef),
  }
  return args => handlers[args[0]!]?.(args) ?? { status: 1, stdout: '' }
}

describe('filename-prefixes-are-grouped', () => {
  const originalArgv = [...process.argv]

  afterEach(() => {
    state.gitCalls = []
    state.gitHandler = () => ({ status: 0, stdout: '' })
    state.logs = []
    process.argv = [...originalArgv]
  })

  it('throws ERR_FILENAME_PREFIX_GIT when git inventory fails', () => {
    state.gitHandler = () => ({ status: 128, stdout: '' })
    assert.throws(
      () => inspectFilenamePrefixes('/tmp/bad-git'),
      (err: Error & { code?: string }) =>
        err.code === 'ERR_FILENAME_PREFIX_GIT' &&
        /Cannot inspect filename groups/.test(err.message),
    )
  })

  it('audits current groups without requiring a baseline', () => {
    state.gitHandler = buildGitHandler({
      deletedFiles: ['src/token-deleted.ts'],
      cachedFiles: [
        'src/token-parse.ts',
        'src/token-format.ts',
        'src/token-verify.ts',
        'src/token-deleted.ts',
        'src/token/parse.ts',
      ],
    })

    const report = inspectFilenamePrefixes('/tmp/repo', { audit: true })
    assert.equal(report.mode, 'audit')
    assert.equal(report.baseline, undefined)
    assert.equal(report.exitCode, 0)
    assert.equal(report.findings.length, 1)
    assert.equal(report.findings[0]!.status, 'audit')
    assert.deepEqual(report.findings[0]!.collisions, ['src/token/parse.ts'])
  })

  it('resolves explicit, event-base, event-before, working-tree, and default-branch baselines', t => {
    const dir = makeTempDir(t)
    const cached = [
      'src/alpha-one.ts',
      'src/alpha-two.ts',
      'src/alpha-three.ts',
    ]

    // 1. Explicit --base success and failure
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      revs: { 'main~1': 'rev-explicit' },
      trees: { 'rev-explicit': cached },
    })
    const explicit = inspectFilenamePrefixes(dir, { base: 'main~1' })
    assert.equal(explicit.baseline?.source, 'explicit')
    assert.equal(explicit.exitCode, 0)

    assert.throws(
      () => inspectFilenamePrefixes(dir, { base: 'missing-ref' }),
      (err: Error & { code?: string }) =>
        err.code === 'ERR_FILENAME_PREFIX_BASELINE',
    )

    // 2. Event file errors: unreadable, non-object
    assert.throws(
      () =>
        inspectFilenamePrefixes(dir, {
          env: { GITHUB_EVENT_PATH: path.join(dir, 'missing.json') },
        }),
      (err: Error & { code?: string }) =>
        err.code === 'ERR_FILENAME_PREFIX_BASELINE',
    )
    const nullEvent = makeEventFile(dir, 'null.json', 'null')
    assert.throws(
      () =>
        inspectFilenamePrefixes(dir, {
          env: { GITHUB_EVENT_PATH: nullEvent },
        }),
      (err: Error & { code?: string }) =>
        err.code === 'ERR_FILENAME_PREFIX_BASELINE',
    )

    // 3. Event pull_request.base.sha (40-hex) with merge-base
    const sha40 = 'a'.repeat(40)
    const prEvent = makeEventFile(
      dir,
      'pr.json',
      JSON.stringify({ pull_request: { base: { sha: sha40 } } }),
    )
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      revs: { [sha40]: sha40 },
      mergeBase: { [sha40]: 'rev-mb' },
      trees: { 'rev-mb': [] },
    })
    const prReport = inspectFilenamePrefixes(dir, {
      env: { GITHUB_EVENT_PATH: prEvent },
    })
    assert.equal(prReport.baseline?.source, 'event-base')
    assert.equal(prReport.exitCode, 1)

    // 4. GITHUB_BASE_REF branch name -> refs/remotes/origin/<name>, and missing merge-base failure
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      revs: { 'refs/remotes/origin/main': 'rev-origin-main' },
      mergeBase: {},
    })
    assert.throws(
      () =>
        inspectFilenamePrefixes(dir, {
          env: { GITHUB_BASE_REF: 'main' },
        }),
      (err: Error & { code?: string }) =>
        err.code === 'ERR_FILENAME_PREFIX_BASELINE',
    )

    // 5. event.before (non-zero) and GITHUB_EVENT_BEFORE (zeroes ignored -> working-tree)
    const beforeEvent = makeEventFile(
      dir,
      'push.json',
      JSON.stringify({ before: 'b'.repeat(40), pull_request: { base: null } }),
    )
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      revs: { ['b'.repeat(40)]: 'rev-before' },
      trees: { 'rev-before': cached },
    })
    const beforeReport = inspectFilenamePrefixes(dir, {
      env: { GITHUB_EVENT_PATH: beforeEvent },
    })
    assert.equal(beforeReport.baseline?.source, 'event-before')

    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      porcelain: ' M src/alpha-one.ts\n',
      revs: { HEAD: 'rev-head' },
      trees: { 'rev-head': cached },
    })
    const wtReport = inspectFilenamePrefixes(dir, {
      env: { GITHUB_EVENT_BEFORE: '0'.repeat(40) },
    })
    assert.equal(wtReport.baseline?.source, 'working-tree')

    // 6. Default branch fallback: symbolic-ref absent -> main absent -> master present with different merge-base
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      revs: {
        'refs/remotes/origin/master': 'rev-master',
        HEAD: 'rev-head',
      },
      mergeBase: { 'rev-master': 'rev-fork' },
      trees: { 'rev-fork': cached },
    })
    const branchReport = inspectFilenamePrefixes(dir, { env: {} })
    assert.equal(branchReport.baseline?.source, 'default-branch')

    // 7. Default branch merge-base fails
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      symbolicRef: 'refs/remotes/origin/main',
      revs: { 'refs/remotes/origin/main': 'rev-main' },
      mergeBase: {},
    })
    assert.throws(
      () => inspectFilenamePrefixes(dir, { env: {} }),
      (err: Error & { code?: string }) =>
        err.code === 'ERR_FILENAME_PREFIX_BASELINE',
    )

    // 8. Default branch merge-base equals HEAD -> breaks to HEAD^ parent
    state.gitHandler = buildGitHandler({
      cachedFiles: cached,
      symbolicRef: 'refs/remotes/origin/main',
      revs: {
        'refs/remotes/origin/main': 'rev-head',
        HEAD: 'rev-head',
        'HEAD^': 'rev-parent',
      },
      mergeBase: { 'rev-head': 'rev-head' },
      trees: { 'rev-parent': cached },
    })
    const parentReport = inspectFilenamePrefixes(dir, { env: {} })
    assert.equal(parentReport.baseline?.source, 'parent')
  })

  it('handles main() across --json, --quiet, existing-skipping, findings, and runMain wiring', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'native')

    const existingFiles = [
      'src/old-one.ts',
      'src/old-two.ts',
      'src/old-three.ts',
    ]
    const addedFiles = [
      ...existingFiles,
      'src/new-one.ts',
      'src/new-two.ts',
      'src/new-three.ts',
    ]

    // --json via runMain entrypoint
    state.gitHandler = buildGitHandler({
      cachedFiles: existingFiles,
      revs: { 'base-ok': 'rev-ok' },
      trees: { 'rev-ok': existingFiles },
    })
    const stdoutWrites: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: unknown) => {
      stdoutWrites.push(String(chunk))
      return true
    })
    process.argv = [
      'node',
      'filename-prefixes-are-grouped.mts',
      '--base',
      'base-ok',
      '--json',
    ]
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    const jsonOut = JSON.parse(stdoutWrites.join('')) as {
      mode: string
      exitCode: number
    }
    assert.equal(jsonOut.mode, 'gate')
    assert.equal(jsonOut.exitCode, 0)

    // --quiet with only existing findings suppresses all logs
    assert.equal(
      main({ root: '/tmp/repo', argv: ['--base', 'base-ok', '--quiet'] }),
      0,
    )
    assert.equal(state.logs.length, 0)

    // Non-quiet gate with existing + new findings skips existing and logs new
    state.gitHandler = buildGitHandler({
      cachedFiles: addedFiles,
      revs: { 'base-mix': 'rev-mix' },
      trees: { 'rev-mix': existingFiles },
    })
    assert.equal(main({ root: '/tmp/repo', argv: ['--base', 'base-mix'] }), 1)
    assert.equal(state.logs.length, 2)
    assert.match(state.logs[0]!, /Filename-prefix baseline: rev-mix/)
    assert.match(state.logs[1]!, /beginning new-.*Collisions: none\./)

    // --audit logs audit header and existing findings too
    state.logs = []
    assert.equal(main({ root: '/tmp/repo', argv: ['--audit'] }), 0)
    assert.equal(state.logs.length, 3)
    assert.match(state.logs[0]!, /Filename-prefix audit:/)
  })
})

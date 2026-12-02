import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResult {
  status: number | null
  stderr?: Buffer | string | undefined
  stdout?: Buffer | string | undefined
}

interface MockState {
  errors: string[]
  fails: string[]
  gitSyncImpl: (args: readonly string[], opts: unknown) => GitSyncResult
  isMain: boolean
  logs: string[]
  pnpmWorkspaceYaml: string
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-trust-gates-test-'))

const MOCK_KEY = Symbol.for('vowen.test.trustGatesAreNotWeakened')

const state: MockState = {
  errors: [],
  fails: [],
  gitSyncImpl: () => ({ status: 0, stderr: '', stdout: '' }),
  isMain: true,
  logs: [],
  pnpmWorkspaceYaml: path.join(tempRoot, 'pnpm-workspace.yaml'),
  repoRoot: tempRoot,
  runMainCalls: [],
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/trust-gates-are-not-weakened.mts'),
).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?trust-gates-mock=1'
const MOCKED_URLS = new Set([
  GIT_EXEC_URL,
  PATHS_URL,
  SCRIPT_OUTPUT_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${GIT_EXEC_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustGatesAreNotWeakened')]
          export function gitSync(args, opts) {
            return s.gitSyncImpl(args, opts)
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustGatesAreNotWeakened')]
          export const REPO_ROOT = s.repoRoot
          export const PNPM_WORKSPACE_YAML = s.pnpmWorkspaceYaml
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustGatesAreNotWeakened')]
          const logger = {
            error: (...args) => s.errors.push(args.map(String).join(' ')),
            fail: (...args) => s.fails.push(args.map(String).join(' ')),
            info: () => {},
            log: (...args) => s.logs.push(args.map(String).join(' ')),
            warn: () => {},
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustGatesAreNotWeakened')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustGatesAreNotWeakened')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/trust-gates-are-not-weakened.mts')
const { ScriptExit } =
  await import('../../../../.vowen/scripts/process/script-result.mts')

after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
  rmSync(tempRoot, { recursive: true, force: true })
})

const VALID_PNPM_WORKSPACE = [
  'minimumReleaseAge: 10080',
  'trustPolicy: no-downgrade',
  'blockExoticSubdeps: true',
  '',
].join('\n')

function resetRepoFixtures(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
  writeFileSync(state.pnpmWorkspaceYaml, VALID_PNPM_WORKSPACE)
}

describe('trust-gates-are-not-weakened', () => {
  beforeEach(() => {
    state.errors.length = 0
    state.fails.length = 0
    state.logs.length = 0
    state.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: '' })
    resetRepoFixtures()
  })

  it('registers entrypoint via runMain when imported as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      state.runMainCalls[0]!.fn()
      assert.equal(process.exitCode, 0)
      assert.equal(state.logs.length, 1)
      assert.match(state.logs[0]!, /floors intact/)
    } finally {
      process.exitCode = prevExitCode
    }
  })

  it('passes cleanly when floors are intact and tracked files are clean', () => {
    const cleanScript = path.join(tempRoot, 'clean.sh')
    const missingFile = path.join(tempRoot, 'deleted.sh')
    const testMts = path.join(tempRoot, 'sample.test.mts')
    const testTs = path.join(tempRoot, 'sample.test.ts')
    const liveSelfGuard = path.join(
      tempRoot,
      '.claude/hooks/vowen/npmrc-trust-optout-guard/hook.mts',
    )
    const liveSelfShared = path.join(
      tempRoot,
      '.claude/hooks/vowen/_shared/npmrc-trust.mts',
    )
    const catalogSelfGuard = path.join(
      tempRoot,
      'packages/ai/catalog/hooks/vowen/npmrc-trust-optout-guard/hook.mts',
    )

    writeFileSync(cleanScript, '#!/bin/sh\necho ok\n')
    writeFileSync(testMts, 'PNPM_CONFIG_NPMRC_AUTH_FILE=.npmrc\n')
    writeFileSync(testTs, 'NPM_CONFIG_USERCONFIG=.npmrc\n')
    mkdirSync(path.dirname(liveSelfGuard), { recursive: true })
    writeFileSync(liveSelfGuard, 'PNPM_CONFIG_NPMRC_AUTH_FILE=.npmrc\n')
    mkdirSync(path.dirname(liveSelfShared), { recursive: true })
    writeFileSync(liveSelfShared, 'PNPM_CONFIG_NPMRC_AUTH_FILE=.npmrc\n')
    mkdirSync(path.dirname(catalogSelfGuard), { recursive: true })
    writeFileSync(catalogSelfGuard, 'PNPM_CONFIG_NPMRC_AUTH_FILE=.npmrc\n')
    writeFileSync(path.join(tempRoot, '.npmrc'), 'min-release-age=7\n')

    state.gitSyncImpl = args => {
      assert.equal(args[0], 'ls-files')
      return {
        status: 0,
        stdout: [
          cleanScript,
          missingFile,
          testMts,
          testTs,
          liveSelfGuard,
          liveSelfShared,
          catalogSelfGuard,
        ].join('\n'),
      }
    }

    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      mod.main()
      assert.equal(process.exitCode, 0)
      assert.equal(state.logs.length, 1)
      assert.equal(state.fails.length, 0)
    } finally {
      process.exitCode = prevExitCode
    }
  })

  it('handles Buffer stdout from git ls-files', () => {
    const cleanScript = path.join(tempRoot, 'ci.sh')
    writeFileSync(cleanScript, '#!/bin/sh\necho ci\n')
    state.gitSyncImpl = () => ({
      status: 0,
      stdout: Buffer.from(`${cleanScript}\r\n`),
    })

    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      mod.main()
      assert.equal(process.exitCode, 0)
      assert.equal(state.logs.length, 1)
    } finally {
      process.exitCode = prevExitCode
    }
  })

  it('aborts loudly when git ls-files exits non-zero across stderr shapes', () => {
    state.gitSyncImpl = () => ({
      status: 128,
      stderr: 'fatal: not a git repository\n',
    })
    assert.throws(
      () => mod.main(),
      err => err instanceof ScriptExit && err.exitCode === 1,
    )
    assert.match(state.fails[0]!, /git ls-files exited 128 — fatal: not a git/)

    state.fails.length = 0
    state.gitSyncImpl = () => ({
      status: 2,
      stderr: Buffer.from('buffer error\n'),
    })
    assert.throws(
      () => mod.main(),
      err => err instanceof ScriptExit && err.exitCode === 1,
    )
    assert.match(state.fails[0]!, /git ls-files exited 2 — buffer error/)

    state.fails.length = 0
    state.gitSyncImpl = () => ({
      status: null,
      stderr: undefined,
    })
    assert.throws(
      () => mod.main(),
      err => err instanceof ScriptExit && err.exitCode === 1,
    )
    assert.match(state.fails[0]!, /git ls-files exited null$|\n/)
    assert.doesNotMatch(state.fails[0]!, /exited null —/)
  })

  it('fails with exitCode 1 when gate floors are weakened', () => {
    writeFileSync(
      state.pnpmWorkspaceYaml,
      [
        'minimumReleaseAge: 60',
        'trustPolicy: off',
        'blockExoticSubdeps: false',
      ].join('\n'),
    )
    writeFileSync(path.join(tempRoot, '.npmrc'), 'min-release-age=2\n')

    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      mod.main()
      assert.equal(process.exitCode, 1)
      const errOut = state.errors.join('\n')
      const failOut = state.fails.join('\n')
      assert.match(errOut, /supply-chain trust gate\(s\) below the floor/)
      assert.match(failOut, /minimumReleaseAge: saw 60, want >= 10080/)
      assert.match(failOut, /min-release-age: saw 2, want >= 7/)
    } finally {
      process.exitCode = prevExitCode
    }
  })

  it('fails with exitCode 1 when committed opt-outs or npmrc auth placeholders exist', () => {
    const badScript = path.join(tempRoot, 'bad.sh')
    writeFileSync(badScript, 'export PNPM_CONFIG_NPMRC_AUTH_FILE=.npmrc\n')
    writeFileSync(
      path.join(tempRoot, '.npmrc'),
      `//registry.npmjs.org/:_authToken=\${NPM_TOKEN}\n`,
    )
    state.gitSyncImpl = () => ({
      status: 0,
      stdout: `${badScript}\n`,
    })

    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      mod.main()
      assert.equal(process.exitCode, 1)
      const errOut = state.errors.join('\n')
      const failOut = state.fails.join('\n')
      assert.match(errOut, /2 committed pnpm trust-expansion opt-out\(s\)/)
      assert.match(failOut, /PNPM_CONFIG_NPMRC_AUTH_FILE set at line 1/)
      assert.match(
        failOut,
        /\.npmrc: `\$\{ENV\}` placeholder beside an auth\/registry key at line 1/,
      )
    } finally {
      process.exitCode = prevExitCode
    }
  })
})

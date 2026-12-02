import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const MOCK_KEY = Symbol.for('vowen.test.gitHooksExitPropagationMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; ns: string }>,
  errors: [] as string[],
  fails: [] as string[],
  logs: [] as string[],
  runMainCalls: [] as Array<{
    fn: () => void
    meta: ScriptMeta
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:git-hooks-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitHooksExitPropagationMocks')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(message),
              fail: message => state.fails.push(message),
              log: message => state.logs.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:git-hooks-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitHooksExitPropagationMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:git-hooks-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:git-hooks-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitHooksExitPropagationMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/git-hooks-have-exit-status-propagation.mts',
      )
    ) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:git-hooks-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:git-hooks-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:git-hooks-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:git-hooks-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  FALLIBLE_COMMANDS,
  GIT_HOOKS_DIR,
  collectShellHookFiles,
  fallibleCommandOf,
  findDroppedExitStatuses,
  hasErrExit,
  isPathInvocation,
  isShellHookFile,
  joinContinuations,
  main,
  scanHookDir,
} =
  await import('../../../../.vowen/scripts/check/git-hooks-have-exit-status-propagation.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.debugCalls.length = 0
  mockState.errors.length = 0
  mockState.fails.length = 0
  mockState.logs.length = 0
}

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix: string,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeHookFile(root: string, relPath: string, content: string): string {
  const full = path.join(root, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
  return full
}

describe('git-hooks-have-exit-status-propagation', () => {
  it('registers entrypoint via runMain when imported as main module', () => {
    assert.equal(GIT_HOOKS_DIR, '.git-hooks')
    assert.ok(FALLIBLE_COMMANDS.includes('node'))
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('detects path invocations and ignores bare tokens or non-path slashes', () => {
    assert.equal(isPathInvocation('node'), false)
    assert.equal(isPathInvocation('"$VAR"'), false)
    assert.equal(isPathInvocation('foo/bar'), false)
    assert.equal(isPathInvocation('"$DIR/vowen/pre-commit"'), true)
    assert.equal(isPathInvocation("'${DIR}/vowen/pre-commit'"), true)
    assert.equal(isPathInvocation('$(dirname "$0")/hook.sh'), true)
    assert.equal(isPathInvocation('./script.sh'), true)
    assert.equal(isPathInvocation('/usr/local/bin/hook'), true)
  })

  it('detects top-level set -e variants', () => {
    assert.equal(hasErrExit('#!/bin/sh\nset -e\nnode a.mjs\n'), true)
    assert.equal(hasErrExit('  set -euo pipefail\n'), true)
    assert.equal(hasErrExit('#!/bin/sh\necho set -e\nnode a.mjs\n'), false)
  })

  it('joins backslash-continued lines including trailing continuation at EOF', () => {
    const joined = joinContinuations(
      ['node \\', '  --check   foo.mjs', 'git status', 'pnpm run \\  '].join(
        '\n',
      ),
    )
    assert.deepEqual(joined, [
      { line: 1, text: 'node --check foo.mjs' },
      { line: 3, text: 'git status' },
      { line: 4, text: 'pnpm run' },
    ])
  })

  it('identifies fallible commands and ignores comments, assignments, and conditionals', () => {
    assert.equal(fallibleCommandOf(''), undefined)
    assert.equal(fallibleCommandOf('# node foo.mjs'), undefined)
    assert.equal(fallibleCommandOf('OUT=$(git status)'), undefined)
    assert.equal(fallibleCommandOf('if git status; then'), undefined)
    assert.equal(fallibleCommandOf('echo hi'), undefined)
    assert.equal(fallibleCommandOf('node script.mjs'), 'node')
    assert.equal(
      fallibleCommandOf('"$DIR/vowen/pre-commit" "$@"'),
      '$DIR/vowen/pre-commit',
    )
  })

  it('accepts set -e and every valid propagation pattern', () => {
    assert.deepEqual(
      findDroppedExitStatuses('#!/bin/sh\nset -eu\nnode a.mjs\n'),
      [],
    )

    const validHook = [
      '#!/bin/sh',
      'exec node a.mjs',
      'node b.mjs || exit $?',
      'git diff --quiet || exit 1',
      'pnpm test || return $?',
      'sh sub.sh || return 2',
      'node c.mjs || status=$?',
      'exit "$status"',
      'git status || rc=$?',
      'return ${rc}',
      '# Intentional best-effort check',
      'node d.mjs || true',
      '# Intentional no-op fallback',
      'git fetch origin || :',
      'node e.mjs',
      '# captured below',
      'code=$?',
      'exit "$code"',
    ].join('\n')
    assert.deepEqual(findDroppedExitStatuses(validHook), [])
  })

  it('flags bare fallible invocations and invalid ignores or unexited captures', () => {
    const badHook = [
      'node first-line-unexplained.mjs || true',
      '#!/bin/sh',
      'node under-shebang.mjs || true',
      '#',
      'node short-comment.mjs || true',
      '# reason detached by blank line',
      '',
      'node detached.mjs || true',
      'node captured-never-exited.mjs || lost=$?',
      'git status',
      'echo ok',
      '"$DIR/hook.sh"',
    ].join('\n')

    const findings = findDroppedExitStatuses(badHook)
    assert.deepEqual(
      findings.map(f => ({ command: f.command, line: f.line })),
      [
        { command: 'node', line: 1 },
        { command: 'node', line: 3 },
        { command: 'node', line: 5 },
        { command: 'node', line: 8 },
        { command: 'node', line: 9 },
        { command: 'git', line: 10 },
        { command: '$DIR/hook.sh', line: 12 },
      ],
    )
  })

  it('classifies and collects shell hook files recursively in sorted order', t => {
    const tmp = makeTempDir(t, 'vowen-hooks-collect-')
    const shFile = writeHookFile(tmp, 'vowen/helper.sh', 'echo ok\n')
    const extlessBash = writeHookFile(
      tmp,
      'pre-commit',
      '#!/usr/bin/env bash\nset -e\n',
    )
    const extlessSh = writeHookFile(tmp, 'repo/post-merge', '#!/bin/sh\n')
    const extlessText = writeHookFile(tmp, 'README', 'not a shell script\n')
    const nonShellExt = writeHookFile(tmp, 'notes.md', '#!/bin/sh\n')

    assert.equal(isShellHookFile(shFile), true)
    assert.equal(isShellHookFile(extlessBash), true)
    assert.equal(isShellHookFile(extlessSh), true)
    assert.equal(isShellHookFile(extlessText), false)
    assert.equal(isShellHookFile(nonShellExt), false)

    assert.deepEqual(collectShellHookFiles(tmp), [
      extlessBash,
      extlessSh,
      shFile,
    ])
  })

  it('scans missing, empty, clean, and failing hook directories', t => {
    const tmp = makeTempDir(t, 'vowen-hooks-scan-')

    assert.deepEqual(scanHookDir(path.join(tmp, 'missing')), {
      errors: [],
      hooksDirExists: false,
      scanned: 0,
    })

    const emptyHooks = path.join(tmp, 'empty-hooks')
    writeHookFile(emptyHooks, 'notes.txt', 'not a shell hook\n')
    const emptyResult = scanHookDir(emptyHooks)
    assert.equal(emptyResult.hooksDirExists, true)
    assert.equal(emptyResult.scanned, 0)
    assert.equal(emptyResult.errors.length, 1)
    assert.match(emptyResult.errors[0]!, /Resolved zero shell hook files/)

    const dirtyHooks = path.join(tmp, 'dirty-hooks')
    writeHookFile(dirtyHooks, 'pre-commit', '#!/bin/sh\nnode a.mjs\n')
    writeHookFile(dirtyHooks, 'vowen/sub.sh', 'git status\n')
    const dirtyResult = scanHookDir(dirtyHooks)
    assert.equal(dirtyResult.hooksDirExists, true)
    assert.equal(dirtyResult.scanned, 2)
    assert.equal(dirtyResult.errors.length, 2)
    assert.match(dirtyResult.errors[0]!, /Dropped exit status from `node`/)
    assert.match(dirtyResult.errors[1]!, /Dropped exit status from `git`/)
  })

  it('handles missing hooks dir, findings, clean scans, --quiet, and runMain invocation in main()', t => {
    const tmp = makeTempDir(t, 'vowen-hooks-main-')
    const origArgv = process.argv
    const origExitCode = process.exitCode
    const origCwd = process.cwd()
    t.after(() => {
      process.argv = origArgv
      process.exitCode = origExitCode
      process.chdir(origCwd)
    })

    // Missing .git-hooks without --quiet
    resetMocks()
    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    main({ cwd: tmp })
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /no \.git-hooks\/ — skipping/)
    assert.equal(process.exitCode, undefined)

    // Missing .git-hooks with --quiet
    resetMocks()
    process.argv = ['node', 'script.mts', '--quiet']
    main({ cwd: tmp })
    assert.equal(mockState.logs.length, 0)

    // Multiple findings -> blank separator + exitCode = 1
    resetMocks()
    process.argv = ['node', 'script.mts']
    writeHookFile(
      tmp,
      '.git-hooks/pre-commit',
      '#!/bin/sh\nnode one.mjs\ngit status\n',
    )
    main({ cwd: tmp })
    assert.deepEqual(mockState.fails, [
      '[git-hooks-have-exit-status-propagation]',
    ])
    assert.equal(mockState.errors.length, 3)
    assert.equal(mockState.errors[1], '')
    assert.equal(process.exitCode, 1)

    // Clean scan without --quiet -> debugNs called
    resetMocks()
    process.exitCode = undefined
    writeHookFile(
      tmp,
      '.git-hooks/pre-commit',
      '#!/bin/sh\nset -e\nnode one.mjs\n',
    )
    process.chdir(tmp)
    mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /1 shell hook file\(s\) propagate every fallible status/,
    )

    // Clean scan with --quiet -> silent
    resetMocks()
    process.argv = ['node', 'script.mts', '--quiet']
    main({ cwd: tmp })
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.logs.length, 0)
  })
})

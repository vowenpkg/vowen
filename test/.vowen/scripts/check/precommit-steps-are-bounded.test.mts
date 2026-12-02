import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.precommitStepsBoundedMocks')
const mockState = {
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:precommit-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:precommit-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.precommitStepsBoundedMocks')]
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
        '/.vowen/scripts/check/precommit-steps-are-bounded.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:precommit-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:precommit-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findBlockingQualitySteps } =
  await import('../../../../.vowen/scripts/check/precommit-steps-are-bounded.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('precommit-steps-are-bounded', () => {
  const originalArgv = [...process.argv]
  const originalCwd = process.cwd()
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.chdir(originalCwd)
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('ignores blank lines, comments, non-quality commands, and quoted arguments', () => {
    const hookText = [
      '#!/usr/bin/env sh',
      '',
      '   # run_step lint',
      'echo "pnpm run lint && yarn test" \'npm run build; check\'',
      'git diff --cached --name-only',
      'node',
      'run_step security-scan',
    ].join('\r\n')

    assert.deepEqual(findBlockingQualitySteps(hookText), [])
  })

  it('detects step runners, package managers with flags/subcommands, shell prefixes, separators, and direct node scripts', () => {
    const hookText = [
      '! command exec if then run_step_bounded lint:all && run_pkg_step_bounded test:unit',
      'pnpm --filter app -C packages/app --silent run typecheck || npm exec build',
      'yarn --dir web cover; npm test & pnpm coverage | yarn type',
      'node scripts/check.mts',
      'node tools/lint.mjs',
    ].join('\n')

    assert.deepEqual(findBlockingQualitySteps(hookText), [
      'lint (line 1)',
      'test (line 1)',
      'typecheck (line 2)',
      'build (line 2)',
      'cover (line 3)',
      'test (line 3)',
      'coverage (line 3)',
      'type (line 3)',
      'check (line 4)',
      'lint (line 5)',
    ])
  })

  it('runs main() via entrypoint for missing, clean, and blocking pre-commit hooks', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-precommit-test-'))
    t.after(() => {
      process.chdir(originalCwd)
      rmSync(tmpDir, { recursive: true, force: true })
    })
    process.chdir(tmpDir)

    const stdoutLines: string[] = []
    const stderrLines: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutLines.push(String(chunk))
      return true
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrLines.push(String(chunk))
      return true
    })

    // Missing hook: logs skip unless --quiet.
    process.argv = ['node', 'precommit-steps-are-bounded.mts']
    entry.fn()
    assert.match(stdoutLines.join(''), /skipping/)

    stdoutLines.length = 0
    process.argv = ['node', 'precommit-steps-are-bounded.mts', '--quiet']
    entry.fn()
    assert.equal(stdoutLines.length, 0)

    // Clean hook: logs clear unless --quiet.
    const hookDir = path.join(tmpDir, '.git-hooks', 'vowen')
    mkdirSync(hookDir, { recursive: true })
    const hookFile = path.join(hookDir, 'pre-commit')
    writeFileSync(hookFile, '#!/bin/sh\necho fast-security-check\n', 'utf8')

    process.argv = ['node', 'precommit-steps-are-bounded.mts']
    entry.fn()
    assert.match(stdoutLines.join(''), /pre-commit quality path is clear/)

    stdoutLines.length = 0
    process.argv = ['node', 'precommit-steps-are-bounded.mts', '--quiet']
    entry.fn()
    assert.equal(stdoutLines.length, 0)

    // Blocking hook: logs fail + error and sets exitCode = 1.
    writeFileSync(hookFile, 'pnpm run lint\n', 'utf8')
    process.argv = ['node', 'precommit-steps-are-bounded.mts']
    entry.fn()
    assert.equal(process.exitCode, 1)
    assert.match(
      stderrLines.join(''),
      /Blocking quality step\(s\): lint \(line 1\)/,
    )
  })
})

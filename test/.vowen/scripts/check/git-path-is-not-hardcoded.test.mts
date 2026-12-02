import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import { walkSimple as realWalkSimple } from '../../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'

import type { AcornNode } from '../../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResult {
  status: number | null
  stdout: Buffer | string
}

const MOCK_KEY = Symbol.for('vowen.test.gitPathNotHardcodedMocks')
const mockState = {
  argv: [] as string[],
  errors: [] as string[],
  fails: [] as string[],
  gitCalls: [] as Array<{ args: string[]; opts: unknown }>,
  gitHandler: ((_args, _opts) => ({
    status: 0,
    stdout: '',
  })) as (args: string[], opts: unknown) => GitSyncResult,
  infos: [] as string[],
  repoRoot: '/tmp/mock-repo-root',
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: ScriptMeta
  }>,
  walkSimpleHandler: realWalkSimple as (
    source: string,
    visitors: Record<string, (node: AcornNode) => void>,
  ) => void,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:git-path-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitPathNotHardcodedMocks')]
          export function getScriptArgs() {
            return state.argv
          }
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(message),
              fail: message => state.fails.push(message),
              info: message => state.infos.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:git-path-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitPathNotHardcodedMocks')]
          export function gitSync(args, opts) {
            state.gitCalls.push({ args, opts })
            return state.gitHandler(args, opts)
          }
        `,
      }
    }
    if (url === 'mock:git-path-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitPathNotHardcodedMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:git-path-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:git-path-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitPathNotHardcodedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:git-path-ast-core') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitPathNotHardcodedMocks')]
          export function walkSimple(source, visitors) {
            return state.walkSimpleHandler(source, visitors)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/git-path-is-not-hardcoded.mts',
      )
    ) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:git-path-script-output' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:git-path-git-exec' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:git-path-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:git-path-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:git-path-run-main' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
      ) {
        return { shortCircuit: true, url: 'mock:git-path-ast-core' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { hasHardcodedXcodeGit } =
  await import('../../../../.vowen/scripts/check/git-path-is-not-hardcoded.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.argv = []
  mockState.errors.length = 0
  mockState.fails.length = 0
  mockState.gitCalls.length = 0
  mockState.infos.length = 0
  mockState.gitHandler = () => ({ status: 0, stdout: '' })
  mockState.walkSimpleHandler = realWalkSimple
}

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix: string,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('git-path-is-not-hardcoded', () => {
  it('registers main entrypoint via runMain', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('detects hardcoded Xcode git string literals while ignoring comments, numbers, and walker failures', () => {
    const xcodePrefix = '/Applications/Xcode.app'
    assert.equal(
      hasHardcodedXcodeGit(`const gitBin = '${xcodePrefix}/Contents/bin/git'`),
      true,
    )
    assert.equal(
      hasHardcodedXcodeGit(`// ${xcodePrefix}/Contents/bin/git\nconst n = 42`),
      false,
    )
    assert.equal(hasHardcodedXcodeGit('#!/bin/sh\necho hi\n'), false)

    mockState.walkSimpleHandler = () => {
      throw new Error('walker error')
    }
    assert.equal(hasHardcodedXcodeGit('const x = 1'), false)
    mockState.walkSimpleHandler = realWalkSimple
  })

  it('scans scoped files, handles unreadable files, and respects --quiet', async t => {
    const tmp = makeTempDir(t, 'vowen-git-path-scoped-')
    const cleanFile = path.join(tmp, 'clean.mts')
    const badFile = path.join(tmp, 'bad.mts')
    const missingFile = path.join(tmp, 'missing.mts')
    writeFileSync(cleanFile, 'export const bin = "git"\n', 'utf8')
    writeFileSync(
      badFile,
      'export const bin = "/Applications/Xcode.app/Contents/Developer/usr/bin/git"\n',
      'utf8',
    )

    const runMainFn = mockState.runMainCalls[0]!.fn

    // Clean scoped + missing scoped (exercises readFileSync catch) without --quiet
    resetMocks()
    mockState.argv = [cleanFile, missingFile]
    assert.equal(await runMainFn(), 0)
    assert.deepEqual(mockState.infos, [
      '[git-path-is-not-hardcoded] no hardcoded Xcode.app git path found.',
    ])

    // Clean scoped with --quiet
    resetMocks()
    mockState.argv = [cleanFile, '--quiet']
    assert.equal(await runMainFn(), 0)
    assert.equal(mockState.infos.length, 0)

    // Faulty scoped file
    resetMocks()
    mockState.argv = [cleanFile, badFile]
    assert.equal(await runMainFn(), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /git path hardcoding \(1\)/)
    assert.deepEqual(mockState.errors, [`  ${badFile.replaceAll('\\', '/')}`])
    assert.equal(mockState.infos.length, 3)
  })

  it('falls back to trackedSourceFiles() when no paths are passed', async t => {
    const tmp = makeTempDir(t, 'vowen-git-path-tracked-')
    const origCwd = process.cwd()
    t.after(() => process.chdir(origCwd))
    process.chdir(tmp)

    const trackedGood = path.join(tmp, 'ok.mts')
    writeFileSync(trackedGood, 'export const ok = 1\n', 'utf8')

    const runMainFn = mockState.runMainCalls[0]!.fn

    // git ls-files non-zero status -> returns [] and passes
    resetMocks()
    mockState.gitHandler = () => ({ status: 1, stdout: '' })
    assert.equal(await runMainFn(), 0)
    assert.equal(mockState.gitCalls.length, 1)
    assert.deepEqual(mockState.gitCalls[0]!.args, ['ls-files', '-z'])

    // git ls-files returns Buffer stdout with mixed extensions, self-exempt file, and bad file
    resetMocks()
    const badTracked = path.join(tmp, 'bad.js')
    writeFileSync(
      badTracked,
      'const g = "/Applications/Xcode.app/usr/bin/git"\n',
      'utf8',
    )
    mockState.gitHandler = () => ({
      status: 0,
      stdout: Buffer.from(
        [
          'ok.mts',
          'README.md',
          '.vowen/scripts/check/git-path-is-not-hardcoded.mts',
          'test/.vowen/scripts/check/git-path-is-not-hardcoded.test.mts',
          'bad.js',
          '',
        ].join('\0'),
      ),
    })
    assert.equal(await runMainFn(), 1)
    assert.deepEqual(mockState.errors, ['  bad.js'])

    // git ls-files returns string stdout with only clean/non-source files
    resetMocks()
    mockState.gitHandler = () => ({
      status: 0,
      stdout: 'ok.mts\0ignored.txt\0',
    })
    assert.equal(await runMainFn(), 0)
  })
})

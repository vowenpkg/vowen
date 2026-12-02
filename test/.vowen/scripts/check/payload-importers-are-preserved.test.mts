import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResultMock {
  status: number | null
  stdout?: string | undefined
}

interface PayloadImportersMockState {
  debugs: Array<[string, string]>
  errors: string[]
  gitCalls: Array<{ args: readonly string[]; opts: unknown }>
  gitResult: GitSyncResultMock
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const DEFAULT_REPO_ROOT = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-payload-importers-root-'),
)

const MOCK_KEY = Symbol.for('vowen.test.payloadImportersArePreserved')
const globals = globalThis as Record<PropertyKey, unknown>

const state: PayloadImportersMockState = {
  debugs: [],
  errors: [],
  gitCalls: [],
  gitResult: { status: 0, stdout: '' },
  isMain: true,
  repoRoot: DEFAULT_REPO_ROOT,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/payload-importers-are-preserved.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:payload-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:payload-git' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:payload-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:payload-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:payload-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:payload-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:payload-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.payloadImportersArePreserved')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:payload-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.payloadImportersArePreserved')]
          export function gitSync(args, opts) {
            s.gitCalls.push({ args, opts })
            return s.gitResult
          }
        `,
      }
    }
    if (url === 'mock:payload-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.payloadImportersArePreserved')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:payload-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.payloadImportersArePreserved')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:payload-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.payloadImportersArePreserved')].isMain
          }
        `,
      }
    }
    if (url === 'mock:payload-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.payloadImportersArePreserved')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  droppedPayloadImporters,
  main,
  parseImporterKeys,
  readAppliedPaths,
  readCommittedLockfile,
} =
  await import('../../../../.vowen/scripts/check/payload-importers-are-preserved.mts')

function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-payload-importers-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeAppliedFiles(repoRoot: string, content: string): void {
  const target = path.join(
    repoRoot,
    '.cache',
    'vowen',
    'vowen',
    'applied-files',
  )
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function emptyDir(dir: string): void {
  for (const entry of readdirSync(dir)) {
    rmSync(path.join(dir, entry), { recursive: true, force: true })
  }
}

after(() => {
  hook.deregister()
  delete globals[MOCK_KEY]
  rmSync(DEFAULT_REPO_ROOT, { recursive: true, force: true })
})

beforeEach(() => {
  emptyDir(DEFAULT_REPO_ROOT)
  state.debugs = []
  state.errors = []
  state.gitCalls = []
  state.gitResult = { status: 0, stdout: '' }
})

describe('payload-importers-are-preserved', () => {
  it('registers runMain at module load when isMainModule is true', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.fn(), 0)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(
      state.runMainCalls[0]?.meta.describe ?? '',
      /workspace importer/,
    )
    assert.match(state.runMainCalls[0]?.meta.help ?? '', /--fix/)
  })

  it('parseImporterKeys handles empty, quoted, multi-document, and CRLF lockfiles', () => {
    assert.deepEqual([...parseImporterKeys('')], [])
    assert.deepEqual(
      [
        ...parseImporterKeys(
          [
            "lockfileVersion: '9.0'",
            '',
            'settings:',
            '  autoInstallPeers: true',
            '',
            'importers:   ',
            '  .:',
            '    dependencies:',
            '      foo: 1.0.0',
            '',
            "  'packages/alpha':",
            '    devDependencies: {}',
            'packages:',
            '  foo@1.0.0: {}',
            '---',
            'importers:',
            '  "packages\\beta":',
            '    dependencies: {}',
            'snapshots:',
            '  foo@1.0.0: {}',
          ].join('\r\n'),
        ),
      ].toSorted(),
      ['.', 'packages/alpha', 'packages/beta'],
    )
  })

  it('readAppliedPaths returns undefined when missing and normalized paths when present', t => {
    const dir = makeTempDir(t)
    assert.equal(readAppliedPaths(dir), undefined)

    writeAppliedFiles(
      dir,
      '  package.json  \r\n\r\n  hooks\\one\\package.json \n  \n  hooks/two/package.json\n',
    )
    assert.deepEqual([...(readAppliedPaths(dir) ?? [])].toSorted(), [
      'hooks/one/package.json',
      'hooks/two/package.json',
      'package.json',
    ])

    writeAppliedFiles(DEFAULT_REPO_ROOT, 'packages/default/package.json\n')
    assert.deepEqual(
      [...(readAppliedPaths() ?? [])],
      ['packages/default/package.json'],
    )
  })

  it('readCommittedLockfile handles git failures, empty output, and lockfile text', t => {
    const dir = makeTempDir(t)

    state.gitResult = { status: 1, stdout: 'fatal: not found' }
    assert.equal(readCommittedLockfile(dir), undefined)
    assert.deepEqual(state.gitCalls[0], {
      args: ['show', 'HEAD:pnpm-lock.yaml'],
      opts: { cwd: dir },
    })

    state.gitResult = { status: 0, stdout: '' }
    assert.equal(readCommittedLockfile(dir), undefined)

    state.gitResult = { status: 0, stdout: undefined }
    assert.equal(readCommittedLockfile(dir), undefined)

    state.gitResult = { status: 0, stdout: 'importers:\n  .:\n' }
    assert.equal(readCommittedLockfile(), 'importers:\n  .:\n')
    assert.deepEqual(state.gitCalls[3], {
      args: ['show', 'HEAD:pnpm-lock.yaml'],
      opts: { cwd: DEFAULT_REPO_ROOT },
    })
  })

  it('droppedPayloadImporters returns sorted dropped keys owned by appliedPaths', () => {
    const committed = new Set([
      '.',
      'packages/kept',
      'packages/local-only',
      'packages/z-hook',
      'packages/a-hook',
    ])
    const working = new Set(['packages/kept'])
    const applied = new Set([
      'package.json',
      'packages/a-hook/package.json',
      'packages/z-hook/package.json',
    ])

    assert.deepEqual(droppedPayloadImporters(committed, working, applied), [
      '.',
      'packages/a-hook',
      'packages/z-hook',
    ])
    assert.deepEqual(droppedPayloadImporters(committed, committed, applied), [])
  })

  it('main returns 0 when working lockfile, committed lockfile, or applied-files is missing', () => {
    assert.equal(main(), 0)
    assert.match(state.debugs.at(-1)?.[1] ?? '', /no lockfile to judge/)

    writeFileSync(
      path.join(DEFAULT_REPO_ROOT, 'pnpm-lock.yaml'),
      'importers:\n  .:\n',
    )
    state.gitResult = { status: 1, stdout: '' }
    assert.equal(main(), 0)
    assert.match(
      state.debugs.at(-1)?.[1] ?? '',
      /no committed lockfile or applied-files record/,
    )

    state.gitResult = { status: 0, stdout: 'importers:\n  .:\n' }
    assert.equal(main(), 0)
    assert.match(
      state.debugs.at(-1)?.[1] ?? '',
      /no committed lockfile or applied-files record/,
    )
  })

  it('main returns 0 when every vowen-payload importer survives', () => {
    writeFileSync(
      path.join(DEFAULT_REPO_ROOT, 'pnpm-lock.yaml'),
      'importers:\n  hooks/a:\n',
    )
    writeAppliedFiles(DEFAULT_REPO_ROOT, 'hooks/a/package.json\n')
    state.gitResult = {
      status: 0,
      stdout: 'importers:\n  hooks/a:\n  packages/retired:\n',
    }

    assert.equal(main(), 0)
    assert.equal(state.errors.length, 0)
    assert.match(
      state.debugs.at(-1)?.[1] ?? '',
      /every vowen-payload importer survived/,
    )
  })

  it('main logs diagnostics and returns 1 when payload importers are dropped without --fix', t => {
    const origArgv = process.argv
    process.argv = origArgv.filter(arg => arg !== '--fix')
    t.after(() => {
      process.argv = origArgv
    })

    const lockPath = path.join(DEFAULT_REPO_ROOT, 'pnpm-lock.yaml')
    const workingText = 'importers:\n  .:\n'
    const committedText = 'importers:\n  .:\n  hooks/one:\n  hooks/two:\n'
    writeFileSync(lockPath, workingText)
    writeAppliedFiles(
      DEFAULT_REPO_ROOT,
      'hooks/one/package.json\nhooks/two/package.json\n',
    )
    state.gitResult = { status: 0, stdout: committedText }

    assert.equal(main(), 1)
    assert.equal(readFileSync(lockPath, 'utf8'), workingText)
    assert.match(state.errors[0] ?? '', /2 vowen-payload importer\(s\) dropped/)
    assert.ok(state.errors.some(line => line.includes('• hooks/one')))
    assert.ok(state.errors.some(line => line.includes('• hooks/two')))
    assert.match(state.errors.at(-1) ?? '', /re-run with --fix/)
  })

  it('main restores committed lockfile and returns 0 when --fix is passed', t => {
    const origArgv = process.argv
    process.argv = [...origArgv.filter(arg => arg !== '--fix'), '--fix']
    t.after(() => {
      process.argv = origArgv
    })

    const lockPath = path.join(DEFAULT_REPO_ROOT, 'pnpm-lock.yaml')
    const committedText = 'importers:\n  .:\n  hooks/one:\n'
    writeFileSync(lockPath, 'importers:\n  .:\n')
    writeAppliedFiles(DEFAULT_REPO_ROOT, 'hooks/one/package.json\n')
    state.gitResult = { status: 0, stdout: committedText }

    assert.equal(main(), 0)
    assert.equal(readFileSync(lockPath, 'utf8'), committedText)
    assert.equal(state.errors.length, 0)
    assert.match(
      state.debugs.at(-1)?.[1] ?? '',
      /restored the committed pnpm-lock\.yaml, 1 payload importer\(s\) were dropped/,
    )
  })
})

import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as ManifestWriteModule from '../../../../../.vowen/scripts/release/bump/manifest-write.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface ManifestWriteMockState {
  lockstepResult: string[] | undefined
  lockstepCalls: Array<{ layout: NpmWorkspaceLayout; nextVersion: string }>
  fails: string[]
  logs: string[]
  runCaptureCalls: CaptureCall[]
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  successes: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.releaseBumpManifestWriteMocks')
const mockState: ManifestWriteMockState = {
  lockstepResult: ['packages/a/package.json'],
  lockstepCalls: [],
  fails: [],
  logs: [],
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: '' }),
  successes: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const MANIFEST_WRITE_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/manifest-write.mts',
)
const LOCKSTEP_WRITE_URL = resolveUrl(
  '../../../../../.vowen/scripts/release/bump/lockstep-write.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/shared.mts',
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === MANIFEST_WRITE_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === LOCKSTEP_WRITE_URL) {
        return { shortCircuit: true, url: 'mock:mw-lockstep' }
      }
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:mw-script-output' }
      }
      if (resolved.url === SHARED_URL) {
        return { shortCircuit: true, url: 'mock:mw-shared' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mw-lockstep') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpManifestWriteMocks')]
          export async function applyLockstepBump(layout, nextVersion) {
            state.lockstepCalls.push({ layout, nextVersion })
            return state.lockstepResult
          }
        `,
      }
    }
    if (url === 'mock:mw-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpManifestWriteMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.logs.push(msg),
              error: msg => state.fails.push(msg),
              fail: msg => state.fails.push(msg),
              success: msg => state.successes.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:mw-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseBumpManifestWriteMocks')]
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args: [...args], cwd })
            return await state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  commitBumpedFiles,
  replaceVersion,
  replaceVowenBadgeUrl,
  writeAndCommitBump,
  writeBumpedManifests,
} = (await import(MANIFEST_WRITE_URL)) as typeof ManifestWriteModule

function resetMocks(): void {
  mockState.lockstepResult = ['packages/a/package.json']
  mockState.lockstepCalls = []
  mockState.fails = []
  mockState.logs = []
  mockState.runCaptureCalls = []
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
  mockState.successes = []
}

function makeSingleLayout(rootPath: string): NpmWorkspaceLayout {
  return {
    kind: 'single',
    main: undefined,
    packages: [],
    repository: undefined,
    rootPath,
    subject: undefined,
    versionSource: {
      name: '@scope/pkg',
      relManifestPath: 'package.json',
      version: '1.0.0',
    },
  }
}

function makeMultiLayout(rootPath: string): NpmWorkspaceLayout {
  return {
    kind: 'multi',
    main: undefined,
    packages: [],
    repository: undefined,
    rootPath,
    subject: undefined,
    versionSource: {
      name: '@scope/pkg',
      relManifestPath: 'package.json',
      version: '1.0.0',
    },
  }
}

describe('replaceVersion', () => {
  it('replaces only the first version field while preserving formatting', () => {
    const raw =
      '{\n  "name": "@scope/pkg",\n  "version": "1.0.0",\n  "nested": { "version": "9.9.9" }\n}\n'
    const updated = replaceVersion(raw, '2.3.4')
    assert.equal(
      updated,
      '{\n  "name": "@scope/pkg",\n  "version": "2.3.4",\n  "nested": { "version": "9.9.9" }\n}\n',
    )
  })
})

describe('replaceVowenBadgeUrl', () => {
  it('leaves text without matching badge URLs unchanged and escapes package names', () => {
    const raw =
      '![badge](https://socket.dev/api/badge/npm/package/other.pkg/1.0.0)'
    assert.equal(replaceVowenBadgeUrl(raw, '@scope/pkg+name'), raw)
  })

  it('throws ReferenceError when a badge URL matches without global replacement', () => {
    const raw =
      '![badge](https://socket.dev/api/badge/npm/package/@scope/pkg/1.0.0)'
    assert.throws(() => replaceVowenBadgeUrl(raw, '@scope/pkg'), ReferenceError)
  })

  it('replaces matched badge URLs when replacement binding is present', t => {
    Reflect.set(
      globalThis,
      'replacement',
      'https://socket.dev/api/badge/npm/package/@scope/pkg',
    )
    t.after(() => {
      Reflect.deleteProperty(globalThis, 'replacement')
    })

    const raw =
      '[![v](https://socket.dev/api/badge/npm/package/@scope/pkg/1.0.0)](https://socket.dev/npm/package/@scope/pkg)'
    assert.equal(
      replaceVowenBadgeUrl(raw, '@scope/pkg'),
      '[![v](https://socket.dev/api/badge/npm/package/@scope/pkg)](https://socket.dev/npm/package/@scope/pkg)',
    )
  })
})

describe('writeBumpedManifests', () => {
  it('delegates multi-package layouts to applyLockstepBump', async () => {
    resetMocks()
    const layout = makeMultiLayout('/tmp/fake')

    mockState.lockstepResult = ['packages/a/package.json', 'package.json']
    assert.deepEqual(
      await writeBumpedManifests({
        layout,
        nextVersion: '1.2.0',
        packageJsonRaw: '{}',
        rootPath: '/tmp/fake',
      }),
      {
        kind: 'written',
        manifests: ['packages/a/package.json', 'package.json'],
      },
    )

    mockState.lockstepResult = undefined
    assert.deepEqual(
      await writeBumpedManifests({
        layout,
        nextVersion: '1.2.0',
        packageJsonRaw: '{}',
        rootPath: '/tmp/fake',
      }),
      { kind: 'lockstep-failed' },
    )
  })

  it('rewrites single-package manifest through mirror lock', async t => {
    resetMocks()
    const rootPath = mkdtempSync(path.join(os.tmpdir(), 'vowen-mw-single-'))
    t.after(() => {
      try {
        chmodSync(path.join(rootPath, 'package.json'), 0o644)
      } catch {
        // Ignore
      }
      rmSync(rootPath, { recursive: true, force: true })
    })

    const manifestPath = path.join(rootPath, 'package.json')
    const raw = '{\n  "name": "@scope/pkg",\n  "version": "1.0.0"\n}\n'
    writeFileSync(manifestPath, raw, 'utf8')
    chmodSync(manifestPath, 0o444)

    const outcome = await writeBumpedManifests({
      layout: makeSingleLayout(rootPath),
      nextVersion: '1.1.0',
      packageJsonRaw: raw,
      rootPath,
    })

    assert.deepEqual(outcome, {
      kind: 'written',
      manifests: ['package.json'],
    })
    assert.equal(statSync(manifestPath).mode & 0o777, 0o444)
    assert.equal(
      readFileSync(manifestPath, 'utf8'),
      '{\n  "name": "@scope/pkg",\n  "version": "1.1.0"\n}\n',
    )
  })
})

describe('commitBumpedFiles', () => {
  it('returns git add failure when git add exits non-zero', async () => {
    resetMocks()
    mockState.runCaptureHandler = async () => ({ code: 1, stdout: 'err' })

    const outcome = await commitBumpedFiles({
      files: ['package.json', 'CHANGELOG.md'],
      nextVersion: '1.1.0',
      rootPath: '/tmp/repo',
    })

    assert.deepEqual(outcome, {
      messages: ['git add failed.'],
      ok: false,
    })
    assert.equal(mockState.runCaptureCalls.length, 1)
  })

  it('returns git commit failure with stdout when git commit exits non-zero', async () => {
    resetMocks()
    mockState.runCaptureHandler = async (_cmd, args) =>
      args[0] === 'add'
        ? { code: 0, stdout: '' }
        : { code: 1, stdout: 'nothing to commit' }

    const outcome = await commitBumpedFiles({
      files: ['package.json'],
      nextVersion: '1.1.0',
      rootPath: '/tmp/repo',
    })

    assert.deepEqual(outcome, {
      messages: ['git commit failed:', 'nothing to commit'],
      ok: false,
    })
    assert.equal(mockState.runCaptureCalls.length, 2)
  })

  it('stages and commits bumped files on success', async () => {
    resetMocks()

    const outcome = await commitBumpedFiles({
      files: ['package.json', 'CHANGELOG.md'],
      nextVersion: '1.2.3',
      rootPath: '/tmp/repo',
    })

    assert.deepEqual(outcome, { ok: true })
    assert.deepEqual(mockState.runCaptureCalls, [
      {
        cmd: 'git',
        args: ['add', 'package.json', 'CHANGELOG.md'],
        cwd: '/tmp/repo',
      },
      {
        cmd: 'git',
        args: [
          'commit',
          '-o',
          'package.json',
          'CHANGELOG.md',
          '-m',
          'chore: bump version to 1.2.3',
        ],
        cwd: '/tmp/repo',
      },
    ])
  })
})

describe('writeAndCommitBump', () => {
  it('returns failed when multi-package lockstep write fails', async () => {
    resetMocks()
    mockState.lockstepResult = undefined

    const outcome = await writeAndCommitBump({
      changelogPath: '/tmp/repo/CHANGELOG.md',
      changelogText: '# Changelog\n',
      commitMode: 'commit',
      layout: makeMultiLayout('/tmp/repo'),
      nextVersion: '1.1.0',
      packageJsonRaw: '{}',
      rootPath: '/tmp/repo',
    })

    assert.equal(outcome, 'failed')
    assert.deepEqual(mockState.runCaptureCalls, [])
  })

  it('writes manifest and changelog in write-only mode without committing', async t => {
    resetMocks()
    const rootPath = mkdtempSync(path.join(os.tmpdir(), 'vowen-mw-writeonly-'))
    t.after(() => rmSync(rootPath, { recursive: true, force: true }))

    const raw = '{\n  "name": "@scope/pkg",\n  "version": "1.0.0"\n}\n'
    writeFileSync(path.join(rootPath, 'package.json'), raw, 'utf8')
    const changelogPath = path.join(rootPath, 'CHANGELOG.md')

    const outcome = await writeAndCommitBump({
      changelogPath,
      changelogText: '# Changelog\n\n## 1.1.0\n',
      commitMode: 'write-only',
      layout: makeSingleLayout(rootPath),
      nextVersion: '1.1.0',
      packageJsonRaw: raw,
      rootPath,
    })

    assert.equal(outcome, 'written-only')
    assert.equal(
      readFileSync(changelogPath, 'utf8'),
      '# Changelog\n\n## 1.1.0\n',
    )
    assert.deepEqual(mockState.runCaptureCalls, [])
    assert.equal(mockState.successes.length, 1)
    assert.match(mockState.successes[0]!, /--write-only: no commit/)
  })

  it('skips README rewrite when no badge URL changes and commits manifest + changelog', async t => {
    resetMocks()
    const rootPath = mkdtempSync(path.join(os.tmpdir(), 'vowen-mw-commit-'))
    t.after(() => rmSync(rootPath, { recursive: true, force: true }))

    const raw = '{\n  "name": "@scope/pkg",\n  "version": "1.0.0"\n}\n'
    writeFileSync(path.join(rootPath, 'package.json'), raw, 'utf8')
    const readmePath = path.join(rootPath, 'README.md')
    writeFileSync(readmePath, '# Pkg\n', 'utf8')
    const changelogPath = path.join(rootPath, 'CHANGELOG.md')

    const outcome = await writeAndCommitBump({
      changelogPath,
      changelogText: '# Changelog\n',
      commitMode: 'commit',
      layout: makeSingleLayout(rootPath),
      nextVersion: '1.1.0',
      packageName: '@scope/pkg',
      packageJsonRaw: raw,
      readmePath,
      rootPath,
    })

    assert.equal(outcome, 'committed')
    assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
      'add',
      'package.json',
      'CHANGELOG.md',
    ])
    assert.equal(mockState.successes.length, 1)
    assert.match(mockState.successes[0]!, /Bumped to 1\.1\.0\./)
  })

  it('updates README and includes it in the commit when badge URL changes', async t => {
    resetMocks()
    const rootPath = mkdtempSync(path.join(os.tmpdir(), 'vowen-mw-readme-'))
    t.after(() => {
      Reflect.deleteProperty(globalThis, 'replacement')
      rmSync(rootPath, { recursive: true, force: true })
    })

    Reflect.set(
      globalThis,
      'replacement',
      'https://socket.dev/api/badge/npm/package/@scope/pkg',
    )

    const raw = '{\n  "name": "@scope/pkg",\n  "version": "1.0.0"\n}\n'
    writeFileSync(path.join(rootPath, 'package.json'), raw, 'utf8')
    const readmePath = path.join(rootPath, 'README.md')
    writeFileSync(
      readmePath,
      '![badge](https://socket.dev/api/badge/npm/package/@scope/pkg/1.0.0)\n',
      'utf8',
    )
    const changelogPath = path.join(rootPath, 'CHANGELOG.md')

    const outcome = await writeAndCommitBump({
      changelogPath,
      changelogText: '# Changelog\n',
      commitMode: 'commit',
      layout: makeSingleLayout(rootPath),
      nextVersion: '1.1.0',
      packageName: '@scope/pkg',
      packageJsonRaw: raw,
      readmePath,
      rootPath,
    })

    assert.equal(outcome, 'committed')
    assert.equal(
      readFileSync(readmePath, 'utf8'),
      '![badge](https://socket.dev/api/badge/npm/package/@scope/pkg)\n',
    )
    assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
      'add',
      'package.json',
      'CHANGELOG.md',
      'README.md',
    ])
  })

  it('logs commit failure messages and returns failed when git commit fails', async t => {
    resetMocks()
    const rootPath = mkdtempSync(path.join(os.tmpdir(), 'vowen-mw-fail-'))
    t.after(() => rmSync(rootPath, { recursive: true, force: true }))

    const raw = '{\n  "name": "@scope/pkg",\n  "version": "1.0.0"\n}\n'
    writeFileSync(path.join(rootPath, 'package.json'), raw, 'utf8')
    mockState.runCaptureHandler = async (_cmd, args) =>
      args[0] === 'add'
        ? { code: 0, stdout: '' }
        : { code: 1, stdout: 'hook rejected' }

    const outcome = await writeAndCommitBump({
      changelogPath: path.join(rootPath, 'CHANGELOG.md'),
      changelogText: '# Changelog\n',
      commitMode: 'commit',
      layout: makeSingleLayout(rootPath),
      nextVersion: '1.1.0',
      packageName: '@scope/pkg',
      packageJsonRaw: raw,
      readmePath: path.join(rootPath, 'MISSING_README.md'),
      rootPath,
    })

    assert.equal(outcome, 'failed')
    assert.deepEqual(mockState.fails, ['git commit failed:', 'hook rejected'])
    assert.deepEqual(mockState.successes, [])
  })
})

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import { normalizePath } from '../../../../.vowen/scripts/check/_shared/paths.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ExportsMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  gitStdout: string | undefined
  isMain: boolean
  loggerErrors: string[]
  loggerLogs: string[]
  manifest: Record<string, string> | undefined
  readOnlyMirrors: Set<string>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.exportsAreReferenced')
const state: ExportsMockState = {
  debugCalls: [],
  gitStdout: '',
  isMain: true,
  loggerErrors: [],
  loggerLogs: [],
  manifest: undefined,
  readOnlyMirrors: new Set<string>(),
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const globalRecord = globalThis as Record<string, unknown>
const hadNormalizePath = Object.hasOwn(globalRecord, 'normalizePath')
const prevNormalizePath = globalRecord['normalizePath']
const hadDebugNs = Object.hasOwn(globalRecord, 'debugNs')
const prevDebugNs = globalRecord['debugNs']

globalRecord['normalizePath'] = normalizePath
globalRecord['debugNs'] = (namespaces: string, ...args: unknown[]) => {
  state.debugCalls.push({ args, namespaces })
}

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/exports-are-referenced.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:exports-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.exportsAreReferenced')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:exports-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.exportsAreReferenced')]
          export function gitSync() {
            return { status: 0, stdout: s.gitStdout }
          }
        `,
      }
    }
    if (url === 'mock:exports-mirror') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.exportsAreReferenced')]
          export function isReadOnlyMirror(filePath) {
            return s.readOnlyMirrors.has(filePath)
          }
        `,
      }
    }
    if (url === 'mock:exports-pack-fetcher') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.exportsAreReferenced')]
          export async function loadPackAppliedManifestReader() {
            return () => s.manifest
          }
        `,
      }
    }
    if (url === 'mock:exports-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.exportsAreReferenced')].isMain
          }
        `,
      }
    }
    if (url === 'mock:exports-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.exportsAreReferenced')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:exports-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.exportsAreReferenced')]
          export function getScriptLogger() {
            return {
              error: msg => s.loggerErrors.push(String(msg)),
              log: msg => s.loggerLogs.push(String(msg)),
              warn: msg => s.loggerErrors.push(String(msg)),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:exports-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:exports-git' }
      }
      if (specifier === '../fs/mirror/registry.mts') {
        return { shortCircuit: true, url: 'mock:exports-mirror' }
      }
      if (specifier === '../pack/fetcher.mts') {
        return { shortCircuit: true, url: 'mock:exports-pack-fetcher' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:exports-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:exports-run-main' }
      }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/check/_shared/utils.mts') &&
      specifier === '../../process/script-output.mts'
    ) {
      return { shortCircuit: true, url: 'mock:exports-script-output' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DECLARING_PREFIXES,
  EXCLUDED_SEGMENTS,
  SCANNED_EXTENSIONS,
  countIdentifiers,
  declaresExports,
  exportedNames,
  findDeadExports,
  isExcluded,
  trackedTextFiles,
} = await import('../../../../.vowen/scripts/check/exports-are-referenced.mts')

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex')
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): string {
  const fullPath = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
  return fullPath
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-exports-ref-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

after(() => {
  hooks.deregister()
  if (hadNormalizePath) {
    globalRecord['normalizePath'] = prevNormalizePath
  } else {
    delete globalRecord['normalizePath']
  }
  if (hadDebugNs) {
    globalRecord['debugNs'] = prevDebugNs
  } else {
    delete globalRecord['debugNs']
  }
})

beforeEach(() => {
  state.debugCalls = []
  state.gitStdout = ''
  state.loggerErrors = []
  state.loggerLogs = []
  state.manifest = undefined
  state.readOnlyMirrors.clear()
})

describe('exports-are-referenced', () => {
  it('exposes expected constants and entrypoint metadata', () => {
    assert.ok(SCANNED_EXTENSIONS.includes('.mts'))
    assert.deepEqual(DECLARING_PREFIXES, ['.claude/hooks/', 'scripts/'])
    assert.ok(EXCLUDED_SEGMENTS.includes('upstream/'))
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'native')
  })

  it('isExcluded matches excluded segments at start or mid-path and normalizes backslashes', () => {
    assert.equal(isExcluded('_dist/out.js'), true)
    assert.equal(isExcluded('packages/core/node_modules/pkg/index.js'), true)
    assert.equal(isExcluded('upstream\\sub\\file.mts'), true)
    assert.equal(isExcluded('template/generated/mod.ts'), true)
    assert.equal(isExcluded('scripts/repo/tool.mts'), false)
  })

  it('declaresExports checks .mts suffix, exclusions, and declaring prefixes', () => {
    assert.equal(declaresExports('scripts/helper.mts'), true)
    assert.equal(declaresExports('.claude/hooks/pre-tool.mts'), true)
    assert.equal(declaresExports('scripts/helper.ts'), false)
    assert.equal(declaresExports('scripts/_dist/helper.mts'), false)
    assert.equal(declaresExports('packages/lib/index.mts'), false)
  })

  it('exportedNames extracts top-level exports in declaration order', () => {
    const source = [
      'export const ALPHA = 1',
      'export function beta() {}',
      'export async function gamma() {}',
      'export class Delta {}',
      'export interface Epsilon {}',
      'export type Zeta = string',
      '  export const INDENTED = 2',
      'export { ALPHA }',
    ].join('\n')

    assert.deepEqual(exportedNames(source), [
      'ALPHA',
      'beta',
      'gamma',
      'Delta',
      'Epsilon',
      'Zeta',
    ])
    assert.deepEqual(exportedNames('const internalOnly = 1\n'), [])
  })

  it('countIdentifiers accumulates identifier counts into the target map', () => {
    const counts = new Map<string, number>()
    countIdentifiers('const foo = bar + foo', counts)
    countIdentifiers('foo()', counts)

    assert.equal(counts.get('foo'), 3)
    assert.equal(counts.get('bar'), 1)
    assert.equal(counts.get('const'), 1)
  })

  it('findDeadExports reports single-file exports occurring at most once and sorts deterministically', () => {
    const declarations = new Map<string, readonly string[]>([
      ['shared', ['scripts/a.mts', 'scripts/b.mts']],
      ['used', ['scripts/a.mts']],
      ['zDead', ['scripts/a.mts']],
      ['aDead', ['scripts/a.mts']],
      ['earlierFileDead', ['scripts/0.mts']],
    ])
    const occurrences = new Map<string, number>([
      ['shared', 2],
      ['used', 2],
      ['zDead', 1],
      ['aDead', 1],
    ])

    assert.deepEqual(findDeadExports(declarations, occurrences), [
      { file: 'scripts/0.mts', name: 'earlierFileDead' },
      { file: 'scripts/a.mts', name: 'aDead' },
      { file: 'scripts/a.mts', name: 'zDead' },
    ])
  })

  it('trackedTextFiles filters blanks, excluded trees, read-only mirrors, and non-text extensions', t => {
    const dir = makeTempDir(t)
    const mirrorPath = path.join(dir, 'scripts/mirror.mts')
    state.readOnlyMirrors.add(mirrorPath)
    state.gitStdout = [
      '',
      '  scripts/keep.mts  ',
      'scripts/mirror.mts\r',
      '_dist/ignored.js',
      'assets/logo.png',
      'docs/readme.md',
    ].join('\n')

    assert.deepEqual(trackedTextFiles(dir), [
      'scripts/keep.mts',
      'docs/readme.md',
    ])

    state.gitStdout = undefined
    assert.deepEqual(trackedTextFiles(dir), [])
  })

  it('main reports zero dead exports with debugNs and --json output', async t => {
    const dir = makeTempDir(t)
    const outsideDir = makeTempDir(t)
    state.setRepoRoot!(dir)

    writeRepoFile(
      dir,
      'scripts/a.mts',
      'export function aliveFromPack() {}\nexport const dup = 1\n',
    )
    writeRepoFile(dir, 'scripts/b.mts', 'export const dup = 2\n')
    writeRepoFile(dir, 'docs/note.md', 'plain doc without symbol\n')

    const packConsumerContent = 'aliveFromPack()\n'
    const badDigestContent = 'deadNeverCounted()\n'
    const outsideTarget = writeRepoFile(
      outsideDir,
      'outside.mts',
      'aliveFromOutside()\n',
    )
    writeRepoFile(dir, '.claude/pack/good.mts', packConsumerContent)
    writeRepoFile(dir, '.claude/pack/bad-hash.mts', badDigestContent)
    mkdirSync(path.join(dir, '.claude/pack'), { recursive: true })
    symlinkSync(outsideTarget, path.join(dir, '.claude/pack/escape.mts'))

    state.manifest = {
      '.claude/pack/bad-hash.mts': '0'.repeat(64),
      '.claude/pack/escape.mts': sha256('aliveFromOutside()\n'),
      '.claude/pack/good.mts': sha256(packConsumerContent),
      '.claude/pack/missing.mts': sha256('x'),
      'assets/image.png': sha256('png'),
      'docs/note.md': sha256('plain doc without symbol\n'),
      'upstream/skip.mts': sha256('skip'),
    }

    state.gitStdout = [
      'scripts/a.mts',
      'scripts/b.mts',
      'docs/note.md',
      'scripts/missing-on-disk.mts',
    ].join('\n')

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    process.argv = ['node', 'exports-are-referenced.mts']
    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespaces, 'vowen:check')

    const writes: string[] = []
    const stdoutMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        writes.push(String(chunk))
        return true
      },
    )
    try {
      process.argv = ['node', 'exports-are-referenced.mts', '--json']
      await state.runMainCalls[0]!.fn()
    } finally {
      stdoutMock.mock.restore()
    }
    assert.equal(process.exitCode, 0)
    assert.deepEqual(JSON.parse(writes.join('')), { dead: [] })
  })

  it('main logs findings and sets exitCode 1 in human and --json modes', async t => {
    const dir = makeTempDir(t)
    state.setRepoRoot!(dir)
    writeRepoFile(dir, 'scripts/orphan.mts', 'export const unusedExport = 42\n')
    state.gitStdout = 'scripts/orphan.mts\n'
    state.manifest = undefined

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    process.argv = ['node', 'exports-are-referenced.mts']
    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.ok(
      state.loggerErrors.some(line =>
        line.includes('1 export(s) are referenced nowhere'),
      ),
    )
    assert.ok(
      state.loggerErrors.some(line =>
        line.includes('scripts/orphan.mts: unusedExport'),
      ),
    )

    const writes: string[] = []
    const stdoutMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        writes.push(String(chunk))
        return true
      },
    )
    try {
      process.argv = ['node', 'exports-are-referenced.mts', '--json']
      await state.runMainCalls[0]!.fn()
    } finally {
      stdoutMock.mock.restore()
    }
    assert.equal(process.exitCode, 1)
    assert.deepEqual(JSON.parse(writes.join('')), {
      dead: [{ file: 'scripts/orphan.mts', name: 'unusedExport' }],
    })
  })
})

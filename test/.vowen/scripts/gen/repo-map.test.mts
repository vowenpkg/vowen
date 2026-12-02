import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as RepoMapModule from '../../../../.vowen/scripts/gen/repo-map.mts'

interface RepoMapMockState {
  setRepoRoot?: ((dir: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.repoMap.test.mocks')
const mockState: RepoMapMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gen/repo-map.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-repomap-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const pathsMockPath = path.join(harnessDir, 'paths-mock.mts')
const realPathsUrl = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
writeFileSync(
  pathsMockPath,
  `import * as real from ${JSON.stringify(realPathsUrl)}
const state = globalThis[Symbol.for('vowen.repoMap.test.mocks')]
export let REPO_ROOT = real.REPO_ROOT
state.setRepoRoot = value => { REPO_ROOT = value }
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === SCRIPT_URL && specifier === '../paths.mts') {
      return { shortCircuit: true, url: pathToFileURL(pathsMockPath).href }
    }
    return nextResolve(specifier, ctx)
  },
})

const repoMapMod = (await import(SCRIPT_URL)) as typeof RepoMapModule
const {
  buildSkeleton,
  cacheRelPath,
  collectFiles,
  DEFAULT_OUT_DIR,
  extractSymbols,
  gitChangedSources,
  main,
  parseArgs,
  pruneOrphanSkeletons,
  SCRIPT_META,
  SKELETON_EXT,
  writeCache,
} = repoMapMod

function makeTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-repomap-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runGit(cwd: string, args: readonly string[]): void {
  const res = spawnSync(
    'git',
    [
      '-c',
      'user.name=Test User',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  )
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`)
}

function captureStreams(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  })
  return { stdout, stderr }
}

test('extractSymbols extracts top-level declarations and line spans across LF and CRLF', () => {
  assert.deepEqual(
    extractSymbols('// just a comment\n  const indented = 1\n'),
    [],
  )

  const source = [
    '// header comment',
    'export const VERSION = 1',
    'export default async function run(arg: string): Promise<void> {',
    '  return undefined',
    '}',
    'export abstract class BaseService {',
    '  abstract run(): void',
    '}',
    'type ID = string',
    'interface Opts {',
    '  flag: boolean',
    '}',
    'enum Mode { A, B }',
    'function* gen() {',
    '  yield 1',
    '}',
    'namespace Helpers {}',
    'let counter = 0',
    'var legacy = true',
  ].join('\r\n')

  const symbols = extractSymbols(source)
  assert.deepEqual(
    symbols.map(s => ({
      kind: s.kind,
      name: s.name,
      startLine: s.startLine,
      endLine: s.endLine,
      signature: s.signature,
    })),
    [
      {
        kind: 'const',
        name: 'VERSION',
        startLine: 2,
        endLine: 2,
        signature: 'export const VERSION = 1',
      },
      {
        kind: 'function',
        name: 'run',
        startLine: 3,
        endLine: 5,
        signature:
          'export default async function run(arg: string): Promise<void>',
      },
      {
        kind: 'class',
        name: 'BaseService',
        startLine: 6,
        endLine: 8,
        signature: 'export abstract class BaseService',
      },
      {
        kind: 'type',
        name: 'ID',
        startLine: 9,
        endLine: 9,
        signature: 'type ID = string',
      },
      {
        kind: 'interface',
        name: 'Opts',
        startLine: 10,
        endLine: 12,
        signature: 'interface Opts',
      },
      {
        kind: 'enum',
        name: 'Mode',
        startLine: 13,
        endLine: 13,
        signature: 'enum Mode { A, B }',
      },
      {
        kind: 'function*',
        name: 'gen',
        startLine: 14,
        endLine: 16,
        signature: 'function* gen()',
      },
      {
        kind: 'namespace',
        name: 'Helpers',
        startLine: 17,
        endLine: 17,
        signature: 'namespace Helpers {}',
      },
      {
        kind: 'let',
        name: 'counter',
        startLine: 18,
        endLine: 18,
        signature: 'let counter = 0',
      },
      {
        kind: 'var',
        name: 'legacy',
        startLine: 19,
        endLine: 19,
        signature: 'var legacy = true',
      },
    ],
  )
})

test('buildSkeleton formats header, symbol lines, and byte sizes', () => {
  const source = 'export function hello() {\n  return "world"\n}\n'
  const res = buildSkeleton('src/hello.mts', source)
  assert.equal(
    res.text,
    'src/hello.mts (4 lines, 1 symbols)\n  1-4  export function hello()',
  )
  assert.equal(res.sourceBytes, Buffer.byteLength(source))
  assert.equal(res.skeletonBytes, Buffer.byteLength(res.text))
})

test('collectFiles handles single files, source extensions, and skipped directories', t => {
  const dir = makeTempDir(t)
  const single = path.join(dir, 'single.mts')
  writeFileSync(single, 'export const a = 1\n')
  assert.deepEqual(collectFiles(single), [single])

  const validFiles = [
    'a.ts',
    'b.mts',
    'c.mjs',
    'd.cts',
    'e.cjs',
    'nested/f.mts',
  ]
  for (const rel of validFiles) {
    const abs = path.join(dir, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, 'export const x = 1\n')
  }
  writeFileSync(path.join(dir, 'README.md'), '# docs\n')
  writeFileSync(path.join(dir, 'cached.skel'), 'skel\n')

  for (const skip of [
    '_dist',
    '_shared',
    '.git',
    '.repo-map',
    'build',
    'coverage',
    'dist',
    'node_modules',
  ]) {
    const skipped = path.join(dir, skip, 'ignored.mts')
    mkdirSync(path.dirname(skipped), { recursive: true })
    writeFileSync(skipped, 'export const skip = true\n')
  }

  const collected = collectFiles(dir).toSorted()
  assert.deepEqual(
    collected,
    [single, ...validFiles.map(rel => path.join(dir, rel))].toSorted(),
  )
})

test('cacheRelPath maps source paths under outDir with .skel extension', () => {
  assert.equal(
    cacheRelPath('/repo', '/repo/src/lib/util.mts', '.repo-map'),
    path.join('.repo-map', 'src', 'lib', `util.mts${SKELETON_EXT}`),
  )
})

test('gitChangedSources returns empty for non-git dir and filters changed/untracked files', t => {
  const nonGit = makeTempDir(t)
  writeFileSync(path.join(nonGit, 'file.mts'), 'export const x = 1\n')
  assert.deepEqual(gitChangedSources(nonGit), [])

  const repo = makeTempDir(t)
  runGit(repo, ['init'])
  writeFileSync(path.join(repo, '.gitignore'), 'ignored.mts\n')
  writeFileSync(path.join(repo, 'kept.mts'), 'export const kept = 1\n')
  writeFileSync(path.join(repo, 'deleted.mts'), 'export const gone = 1\n')
  runGit(repo, ['add', '.gitignore', 'kept.mts', 'deleted.mts'])
  runGit(repo, ['commit', '-m', 'init', '--no-gpg-sign'])

  // Modify tracked, delete tracked, stage new, add untracked source + non-source + ignored.
  writeFileSync(path.join(repo, 'kept.mts'), 'export const kept = 2\n')
  rmSync(path.join(repo, 'deleted.mts'))
  writeFileSync(path.join(repo, 'staged.ts'), 'export const staged = 1\n')
  runGit(repo, ['add', 'staged.ts'])
  writeFileSync(path.join(repo, 'untracked.mts'), 'export const u = 1\n')
  writeFileSync(path.join(repo, 'ignored.mts'), 'export const ig = 1\n')
  writeFileSync(path.join(repo, 'notes.md'), '# notes\n')

  const changed = gitChangedSources(repo).toSorted()
  assert.deepEqual(
    changed,
    [
      path.join(repo, 'kept.mts'),
      path.join(repo, 'staged.ts'),
      path.join(repo, 'untracked.mts'),
    ].toSorted(),
  )
})

test('writeCache writes skeletons, handles mirror locks, skips or writes index.txt, and handles empty sources', t => {
  const repo = makeTempDir(t)
  const fileB = path.join(repo, 'b.mts')
  const fileA = path.join(repo, 'sub/a.mts')
  mkdirSync(path.dirname(fileA), { recursive: true })
  writeFileSync(fileB, 'export const b = 1\n')
  writeFileSync(fileA, 'export function alpha() {\n  return 1\n}\n')

  // Pre-create read-only mirror-locked skeleton to verify writeThroughMirrorLock.
  const lockedSkel = path.join(repo, DEFAULT_OUT_DIR, `b.mts${SKELETON_EXT}`)
  mkdirSync(path.dirname(lockedSkel), { recursive: true })
  writeFileSync(lockedSkel, 'stale\n')
  chmodSync(lockedSkel, 0o444)

  const withIndex = writeCache(repo, [fileB, fileA], DEFAULT_OUT_DIR, {
    writeIndex: true,
  })
  assert.equal(withIndex.filesWritten, 2)
  assert.ok(withIndex.sourceTotal > 0)
  assert.ok(withIndex.skeletonTotal > 0)
  assert.ok(readFileSync(lockedSkel, 'utf8').includes('export const b = 1'))

  const indexContent = readFileSync(
    path.join(repo, DEFAULT_OUT_DIR, 'index.txt'),
    'utf8',
  )
  assert.ok(indexContent.includes('# 2 files,'))
  assert.ok(indexContent.indexOf('b.mts') < indexContent.indexOf('sub/a.mts'))

  // writeIndex: false skips index.txt creation.
  const noIndexOut = '.no-index-map'
  writeCache(repo, [fileB], noIndexOut, { writeIndex: false })
  assert.equal(existsSync(path.join(repo, noIndexOut, 'index.txt')), false)
  assert.equal(
    existsSync(path.join(repo, noIndexOut, `b.mts${SKELETON_EXT}`)),
    true,
  )

  // Empty sourceTotal === 0 exercises zero-division guard.
  const emptyFile = path.join(repo, 'empty.mts')
  writeFileSync(emptyFile, '')
  const zeroOut = '.zero-map'
  const zeroRes = writeCache(repo, [emptyFile], zeroOut, { writeIndex: true })
  assert.equal(zeroRes.sourceTotal, 0)
  assert.ok(
    readFileSync(path.join(repo, zeroOut, 'index.txt'), 'utf8').includes(
      '100.0% saved',
    ),
  )
})

test('pruneOrphanSkeletons handles missing cache dir and removes orphaned skeletons and empty dirs', t => {
  const repo = makeTempDir(t)
  assert.equal(pruneOrphanSkeletons(repo, DEFAULT_OUT_DIR), 0)

  const liveSource = path.join(repo, 'live/keep.mts')
  mkdirSync(path.dirname(liveSource), { recursive: true })
  writeFileSync(liveSource, 'export const k = 1\n')

  const cacheRoot = path.join(repo, DEFAULT_OUT_DIR)
  const liveSkel = path.join(cacheRoot, `live/keep.mts${SKELETON_EXT}`)
  const orphanSkel = path.join(cacheRoot, `gone/old.mts${SKELETON_EXT}`)
  mkdirSync(path.dirname(liveSkel), { recursive: true })
  mkdirSync(path.dirname(orphanSkel), { recursive: true })
  writeFileSync(path.join(cacheRoot, 'index.txt'), '# index\n')
  writeFileSync(liveSkel, 'live\n')
  writeFileSync(orphanSkel, 'orphan\n')

  const removed = pruneOrphanSkeletons(repo, DEFAULT_OUT_DIR)
  assert.equal(removed, 1)
  assert.equal(existsSync(orphanSkel), false)
  assert.equal(existsSync(path.join(cacheRoot, 'gone')), false)
  assert.equal(existsSync(liveSkel), true)
  assert.equal(existsSync(path.join(cacheRoot, 'index.txt')), true)
  assert.equal(existsSync(cacheRoot), true)
})

test('parseArgs parses flags, outDir fallback, and positional roots', () => {
  assert.deepEqual(parseArgs([]), {
    changed: false,
    outDir: DEFAULT_OUT_DIR,
    roots: [],
    write: false,
  })
  assert.deepEqual(
    parseArgs(['--write', '--changed', '--out', 'custom-cache', 'src', 'lib']),
    {
      changed: true,
      outDir: 'custom-cache',
      roots: ['src', 'lib'],
      write: true,
    },
  )
  assert.deepEqual(parseArgs(['src', '--out']), {
    changed: false,
    outDir: DEFAULT_OUT_DIR,
    roots: ['src'],
    write: false,
  })
})

test('main handles missing path error, stdout mode, --write default root, and --write --changed pruning', t => {
  const { stdout, stderr } = captureStreams(t)
  const repo = makeTempDir(t)
  const savedArgv = [...process.argv]
  const savedExitCode = process.exitCode
  const savedCwd = process.cwd()
  mockState.setRepoRoot!(repo)
  t.after(() => {
    process.chdir(savedCwd)
    process.argv = savedArgv
    process.exitCode = savedExitCode
  })

  assert.equal(typeof SCRIPT_META.describe, 'string')
  assert.equal(typeof SCRIPT_META.help, 'string')

  // 1. No path given without --write / --changed.
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.ok(stderr.join('').includes('What: no path given.'))

  // 2. Stdout mode on a non-empty file and an empty file.
  const srcFile = path.join(repo, 'mod.mts')
  const emptyFile = path.join(repo, 'empty.mts')
  writeFileSync(srcFile, 'export const a = 1\n')
  writeFileSync(emptyFile, '')

  stdout.length = 0
  stderr.length = 0
  process.argv = ['node', SCRIPT_PATH, srcFile]
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, undefined)
  assert.ok(stdout.join('').includes('export const a = 1'))
  assert.ok(stderr.join('').includes('[1 files] source'))

  stdout.length = 0
  stderr.length = 0
  process.argv = ['node', SCRIPT_PATH, emptyFile]
  main()
  assert.ok(stderr.join('').includes('100.0% saved'))

  // 3. --write with no explicit roots defaults to '.' and writes index.txt.
  process.chdir(repo)
  stdout.length = 0
  stderr.length = 0
  process.argv = ['node', SCRIPT_PATH, '--write']
  main()
  assert.equal(existsSync(path.join(repo, DEFAULT_OUT_DIR, 'index.txt')), true)
  assert.ok(stderr.join('').includes('wrote 2 skeleton(s) to .repo-map/'))
  assert.equal(stderr.join('').includes('pruned'), false)

  // 4. --write --changed on a git repo with an orphan skeleton prunes it and skips index.txt.
  runGit(repo, ['init'])
  runGit(repo, ['add', 'mod.mts', 'empty.mts'])
  runGit(repo, ['commit', '-m', 'init', '--no-gpg-sign'])

  // Create orphan in custom cache dir and clean git tree first (0 changed files).
  const customOut = 'custom-map'
  const orphanPath = path.join(repo, customOut, `removed.mts${SKELETON_EXT}`)
  mkdirSync(path.dirname(orphanPath), { recursive: true })
  writeFileSync(orphanPath, 'stale\n')

  stderr.length = 0
  process.argv = [
    'node',
    SCRIPT_PATH,
    '--write',
    '--changed',
    '--out',
    customOut,
  ]
  main()
  assert.ok(
    stderr
      .join('')
      .includes(
        '[repo-map] wrote 0 skeleton(s) to custom-map/ (source 0KB → skeleton 0KB; 100.0% saved; pruned 1 orphan(s))',
      ),
  )
  assert.equal(existsSync(orphanPath), false)
  assert.equal(existsSync(path.join(repo, customOut, 'index.txt')), false)
})

test('CLI entrypoint executes in isolated child process via registerHooks', t => {
  const repo = makeTempDir(t)
  const hookDir = makeTempDir(t)
  writeFileSync(path.join(repo, 'app.mts'), 'export function run() {}\n')

  const preload = path.join(hookDir, 'preload.mjs')
  const pathsMock = path.join(hookDir, 'paths-mock.mjs')
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(repo)}\n`)
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/gen/repo-map.mts') && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const res = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--write', '--out', '.repo-map'],
    { cwd: repo, encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  assert.match(
    res.stderr,
    /\[repo-map\] wrote 1 skeleton\(s\) to \.repo-map\//u,
  )
  assert.equal(
    existsSync(path.join(repo, '.repo-map', `app.mts${SKELETON_EXT}`)),
    true,
  )
})

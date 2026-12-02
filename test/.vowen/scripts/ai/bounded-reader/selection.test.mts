import assert from 'node:assert/strict'
import { spawnSync as rawSpawnSync } from 'node:child_process'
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
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SelectionMockState {
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        error?: Error | undefined
        status: number | null
        stdout: string | null
      })
    | undefined
  lstat?: ((target: string) => Promise<unknown>) | undefined
  open?: ((target: string, flags: number) => Promise<unknown>) | undefined
  realpath?: ((target: string) => Promise<string>) | undefined
  stat?: ((target: string) => Promise<unknown>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.bounded-reader.selection.test.mocks')
const mockState: SelectionMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bounded-reader/selection.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const CHILD_MOCK_URL = `${CHILD_PROCESS_URL}?selection-mock=1`
const FS_MOCK_URL = 'vowen-mock://selection/fs-promises'

const CHILD_WRAPPER_SOURCE = `
import * as realChildProcess from ${JSON.stringify(CHILD_PROCESS_URL)}
const state = globalThis[Symbol.for('vowen.bounded-reader.selection.test.mocks')]
export function spawnSync(command, args, options) {
  if (state.spawnSync) {
    return state.spawnSync(command, args, options)
  }
  return realChildProcess.spawnSync(command, args, options)
}
`

const FS_WRAPPER_SOURCE = `
import * as realFs from 'node:fs/promises'
const state = globalThis[Symbol.for('vowen.bounded-reader.selection.test.mocks')]
export function lstat(target) {
  return state.lstat ? state.lstat(target) : realFs.lstat(target)
}
export function open(target, flags) {
  return state.open ? state.open(target, flags) : realFs.open(target, flags)
}
export function realpath(target) {
  return state.realpath ? state.realpath(target) : realFs.realpath(target)
}
export function stat(target) {
  return state.stat ? state.stat(target) : realFs.stat(target)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: CHILD_MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === CHILD_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_WRAPPER_SOURCE,
      }
    }
    if (url === FS_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: FS_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const { ReaderSelectionError, revalidateReaderSources, selectReaderSources } =
  await import('../../../../../.vowen/scripts/ai/bounded-reader/selection.mts')
const { READER_MAX_INPUT_BYTES } =
  await import('../../../../../.vowen/scripts/ai/bounded-reader/types.mts')
const realFs = await import('node:fs/promises')

function createTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reader-selection-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const repo = path.join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  const init = rawSpawnSync('git', ['init', '-q'], {
    cwd: repo,
    encoding: 'utf8',
  })
  assert.equal(init.status, 0, init.stderr)
  return repo
}

describe('bounded-reader/selection', () => {
  beforeEach(() => {
    mockState.spawnSync = undefined
    mockState.lstat = undefined
    mockState.open = undefined
    mockState.realpath = undefined
    mockState.stat = undefined
  })

  it('constructs ReaderSelectionError with code and message', () => {
    const err = new ReaderSelectionError('READER_TEST_CODE')
    assert.equal(err.name, 'ReaderSelectionError')
    assert.equal(err.code, 'READER_TEST_CODE')
    assert.ok(err.message.includes('READER_TEST_CODE'))
  })

  it('selects and revalidates valid files and detects mutations', async t => {
    const repo = createTempRepo(t)
    const otherRepo = createTempRepo(t)
    mkdirSync(path.join(repo, 'src'), { recursive: true })
    writeFileSync(path.join(repo, 'src/index.ts'), 'export const value = 1\n')
    writeFileSync(path.join(repo, '.gitignore'), '*.log\n!keep.log\n')
    writeFileSync(path.join(repo, 'keep.log'), 'kept\n')

    const result = await selectReaderSources({
      repository: repo,
      paths: ['src/index.ts', 'src/index.ts', 'keep.log'],
    })

    assert.equal(result.exclusions.length, 0)
    assert.equal(result.sources.length, 2)
    assert.equal(result.sources[0]?.path, 'src/index.ts')
    assert.equal(result.sources[0]?.content, 'export const value = 1\n')
    assert.equal(result.sources[1]?.path, 'keep.log')
    assert.equal(await revalidateReaderSources(repo, result.sources), true)

    assert.equal(
      await revalidateReaderSources(otherRepo, result.sources),
      false,
    )
    assert.equal(
      await revalidateReaderSources(repo, [
        { path: 'src/index.ts', content: 'x', sha256: 'y' },
      ]),
      false,
    )

    const tampered = { ...result.sources[0]!, content: 'tampered' }
    assert.equal(await revalidateReaderSources(repo, [tampered]), false)

    // Mutate real source object content after passing snapshot check?
    // Create a fresh selection to test source.path/content/sha256 mismatch directly
    const sel2 = await selectReaderSources({
      repository: repo,
      paths: ['src/index.ts'],
    })
    sel2.sources[0]!.sha256 = 'deadbeef'
    assert.equal(await revalidateReaderSources(repo, sel2.sources), false)

    // File modified on disk invalidates revalidation
    writeFileSync(path.join(repo, 'src/index.ts'), 'export const value = 2\n')
    assert.equal(await revalidateReaderSources(repo, result.sources), false)

    // Deleted file hits catch branch and returns false
    rmSync(path.join(repo, 'src/index.ts'))
    assert.equal(await revalidateReaderSources(repo, result.sources), false)
  })

  it('detects exclusion reason changes during revalidation', async t => {
    const repo = createTempRepo(t)
    writeFileSync(path.join(repo, 'notes.txt'), 'hello\n')
    const result = await selectReaderSources({
      repository: repo,
      paths: ['notes.txt'],
    })
    assert.equal(await revalidateReaderSources(repo, result.sources), true)

    writeFileSync(path.join(repo, '.gitignore'), 'notes.txt\n')
    assert.equal(await revalidateReaderSources(repo, result.sources), false)
  })

  it('handles exclusions across outside repo, excluded dirs, submodules, gitignore, and symlinks', async t => {
    const repo = createTempRepo(t)
    const outsideFile = path.join(path.dirname(repo), 'outside.txt')
    writeFileSync(outsideFile, 'outside\n')

    mkdirSync(path.join(repo, 'node_modules/pkg'), { recursive: true })
    writeFileSync(path.join(repo, 'node_modules/pkg/index.js'), 'mod\n')

    mkdirSync(path.join(repo, 'sub/nested'), { recursive: true })
    writeFileSync(path.join(repo, 'sub/nested/mod.ts'), 'sub\n')
    writeFileSync(
      path.join(repo, '.gitmodules'),
      '[submodule "sub"]\n\tpath = sub\n\turl = https://example.com/sub.git\n',
    )

    writeFileSync(path.join(repo, '.gitignore'), '*.secret\n')
    writeFileSync(path.join(repo, 'app.secret'), 'secret\n')

    mkdirSync(path.join(repo, 'dist'), { recursive: true })
    writeFileSync(path.join(repo, 'dist/out.js'), 'built\n')
    symlinkSync(
      path.join(repo, 'dist/out.js'),
      path.join(repo, 'link-to-dist.js'),
    )
    symlinkSync(outsideFile, path.join(repo, 'link-outside.txt'))

    const denied = await selectReaderSources({
      repository: repo,
      paths: [
        '../outside.txt',
        'node_modules/pkg/index.js',
        'sub/nested/mod.ts',
        'app.secret',
        'link-to-dist.js',
        'link-outside.txt',
      ],
    })

    assert.equal(denied.sources.length, 0)
    assert.equal(denied.exclusions.length, 6)
    const byPath = new Map(denied.exclusions.map(e => [e.path, e.reason]))
    assert.equal(byPath.get('../outside.txt'), 'outside repository')
    assert.equal(byPath.get('node_modules/pkg/index.js'), 'excluded directory')
    assert.equal(byPath.get('sub/nested/mod.ts'), 'registered submodule')
    assert.ok(byPath.get('app.secret')?.includes('gitignored path'))
    assert.equal(byPath.get('link-to-dist.js'), 'excluded directory')
    assert.equal(byPath.get('link-outside.txt'), 'outside repository')

    const rejected = await selectReaderSources({
      repository: repo,
      paths: ['app.secret'],
      approve: async () => false,
    })
    assert.equal(rejected.sources.length, 0)
    assert.equal(rejected.exclusions.length, 1)

    const approved = await selectReaderSources({
      repository: repo,
      paths: ['app.secret'],
      approve: async exclusions => {
        assert.equal(exclusions.length, 1)
        return true
      },
    })
    assert.equal(approved.exclusions.length, 0)
    assert.equal(approved.sources.length, 1)
    assert.equal(approved.sources[0]?.content, 'secret\n')

    // Empty .gitmodules (no submodule.*.path entries) still works
    writeFileSync(path.join(repo, '.gitmodules'), '# empty\n')
    const afterEmptyModules = await selectReaderSources({
      repository: repo,
      paths: ['sub/nested/mod.ts'],
    })
    assert.equal(afterEmptyModules.sources.length, 1)
  })

  it('rejects invalid paths, non-regular files, oversized inputs, and binary files', async t => {
    const repo = createTempRepo(t)
    mkdirSync(path.join(repo, 'folder'), { recursive: true })
    writeFileSync(path.join(repo, 'null.bin'), Buffer.from([0x61, 0x00, 0x62]))
    writeFileSync(
      path.join(repo, 'bad-utf8.bin'),
      Buffer.from([0xff, 0xfe, 0xfd]),
    )
    writeFileSync(
      path.join(repo, 'huge.txt'),
      Buffer.alloc(READER_MAX_INPUT_BYTES + 1, 0x61),
    )

    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['a\0b'] }),
      (err: Error & { code?: string }) => err.code === 'READER_INVALID_PATH',
    )

    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['folder'] }),
      (err: Error & { code?: string }) => err.code === 'READER_NOT_REGULAR',
    )

    const nestedDir = path.join(
      'p'.repeat(180),
      'q'.repeat(180),
      'r'.repeat(180),
    )
    mkdirSync(path.join(repo, nestedDir), { recursive: true })
    const longPaths: string[] = []
    for (let i = 0; i < 450; i += 1) {
      const rel = path.join(
        nestedDir,
        `${String(i).padStart(4, '0')}-${'x'.repeat(60)}.txt`,
      )
      writeFileSync(path.join(repo, rel), 'a')
      longPaths.push(rel)
    }

    mockState.spawnSync = () => ({ status: 0, stdout: '' })
    await assert.rejects(
      selectReaderSources({
        repository: repo,
        paths: longPaths,
      }),
      (err: Error & { code?: string }) => err.code === 'READER_INPUT_TOO_LARGE',
    )
    mockState.spawnSync = undefined

    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['huge.txt'] }),
      (err: Error & { code?: string }) => err.code === 'READER_INPUT_TOO_LARGE',
    )

    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['null.bin'] }),
      (err: Error & { code?: string }) => err.code === 'READER_BINARY_SOURCE',
    )

    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['bad-utf8.bin'] }),
      (err: Error & { code?: string }) => err.code === 'READER_BINARY_SOURCE',
    )
  })

  it('rejects non-file .gitmodules and git command failures', async t => {
    const repo = createTempRepo(t)
    writeFileSync(path.join(repo, 'ok.txt'), 'ok\n')
    mkdirSync(path.join(repo, '.gitmodules'), { recursive: true })

    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['ok.txt'] }),
      (err: Error & { code?: string }) =>
        err.code === 'READER_SUBMODULE_METADATA',
    )
    rmSync(path.join(repo, '.gitmodules'), { recursive: true, force: true })

    // Unexpected lstat error on .gitmodules is rethrown
    mockState.lstat = async target => {
      if (target.endsWith('.gitmodules')) {
        const err = new Error('EACCES') as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
      return realFs.lstat(target)
    }
    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['ok.txt'] }),
      (err: NodeJS.ErrnoException) => err.code === 'EACCES',
    )
    mockState.lstat = undefined

    // git failure via error / status null
    mockState.spawnSync = () => ({
      error: new Error('spawn failed'),
      status: null,
      stdout: null,
    })
    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['ok.txt'] }),
      (err: Error & { code?: string }) => err.code === 'READER_GIT_FAILED',
    )

    // gitlink 160000 entry and null stdout handling
    mockState.spawnSync = (_cmd, args) => {
      if (args?.[2] === 'ls-files') {
        return {
          status: 0,
          stdout: '160000 deadbeef 0\tvendor/sub\0',
        }
      }
      return { status: 1, stdout: null }
    }
    mkdirSync(path.join(repo, 'vendor/sub'), { recursive: true })
    writeFileSync(path.join(repo, 'vendor/sub/lib.ts'), 'lib\n')
    const subRes = await selectReaderSources({
      repository: repo,
      paths: ['vendor/sub/lib.ts'],
    })
    assert.equal(subRes.exclusions[0]?.reason, 'registered submodule')
  })

  it('detects TOCTOU changes during selection and reading, and supports multi-chunk reads', async t => {
    const repo = createTempRepo(t)
    const filePath = path.join(repo, 'target.txt')
    writeFileSync(filePath, 'initial content\n')
    writeFileSync(path.join(repo, '.gitignore'), 'ignored.txt\n')
    writeFileSync(path.join(repo, 'ignored.txt'), 'before\n')

    // Change file during approve callback -> READER_SOURCE_CHANGED at L345
    await assert.rejects(
      selectReaderSources({
        repository: repo,
        paths: ['ignored.txt'],
        approve: async () => {
          writeFileSync(path.join(repo, 'ignored.txt'), 'changed content!\n')
          return true
        },
      }),
      (err: Error & { code?: string }) => err.code === 'READER_SOURCE_CHANGED',
    )

    // Multi-chunk read via handle.read returning 4 bytes at a time
    mockState.open = async (target, flags) => {
      const handle = await realFs.open(target, flags)
      let offset = 0
      return {
        stat: () => handle.stat(),
        close: () => handle.close(),
        async read(
          buffer: Buffer,
          bufOffset: number,
          _length: number,
          position: number,
        ) {
          const res = await handle.read(buffer, bufOffset, 4, position)
          offset += res.bytesRead
          return res
        },
      }
    }
    const chunked = await selectReaderSources({
      repository: repo,
      paths: ['target.txt'],
    })
    assert.equal(chunked.sources[0]?.content, 'initial content\n')
    mockState.open = undefined

    // handle.stat() reports non-file / changed identity on first check -> READER_SOURCE_CHANGED (L240)
    mockState.open = async (target, flags) => {
      const handle = await realFs.open(target, flags)
      return {
        close: () => handle.close(),
        async stat() {
          const s = await handle.stat()
          return {
            dev: s.dev,
            ino: s.ino,
            size: s.size + 1,
            mtimeMs: s.mtimeMs,
            ctimeMs: s.ctimeMs,
            isFile: () => false,
          }
        },
        read: handle.read.bind(handle),
      }
    }
    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['target.txt'] }),
      (err: Error & { code?: string }) => err.code === 'READER_SOURCE_CHANGED',
    )
    mockState.open = undefined

    // handle.read exceeds budget even though handle.stat() was within budget -> READER_INPUT_TOO_LARGE (L260)
    mockState.open = async (target, flags) => {
      const handle = await realFs.open(target, flags)
      return {
        close: () => handle.close(),
        stat: () => handle.stat(),
        async read(buffer: Buffer) {
          buffer.fill(0x61)
          return { bytesRead: buffer.length, buffer }
        },
      }
    }
    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['target.txt'] }),
      (err: Error & { code?: string }) => err.code === 'READER_INPUT_TOO_LARGE',
    )
    mockState.open = undefined

    // after = handle.stat() mismatches initial metadata -> READER_SOURCE_CHANGED (L275)
    mockState.open = async (target, flags) => {
      const handle = await realFs.open(target, flags)
      let statCalls = 0
      return {
        close: () => handle.close(),
        async stat() {
          statCalls += 1
          const s = await handle.stat()
          if (statCalls === 2) {
            return {
              dev: s.dev,
              ino: s.ino,
              size: s.size,
              mtimeMs: s.mtimeMs + 1,
              ctimeMs: s.ctimeMs,
              isFile: () => true,
            }
          }
          return s
        },
        read: handle.read.bind(handle),
      }
    }
    await assert.rejects(
      selectReaderSources({ repository: repo, paths: ['target.txt'] }),
      (err: Error & { code?: string }) => err.code === 'READER_SOURCE_CHANGED',
    )
    mockState.open = undefined
  })
})

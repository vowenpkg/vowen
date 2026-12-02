import assert from 'node:assert/strict'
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
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface RefsMockState {
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.lockStepRefsResolve')
const state: RefsMockState = {
  isMain: true,
  repoRoot: os.tmpdir(),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/lock-step-refs-resolve.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:lock-step-refs-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:lock-step-refs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:lock-step-refs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:lock-step-refs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lockStepRefsResolve')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:lock-step-refs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.lockStepRefsResolve')].isMain
          }
        `,
      }
    }
    if (url === 'mock:lock-step-refs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lockStepRefsResolve')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { formatFindings, loadConfig, main, resolveRef, scanFile, walk } =
  await import('../../../../.vowen/scripts/check/lock-step-refs-resolve.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-step-refs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(root: string, rel: string, content: string): string {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
  return full
}

function writeConfig(root: string, content: unknown): void {
  writeRepoFile(
    root,
    '.config/repo/lock-step-refs.json',
    typeof content === 'string' ? content : JSON.stringify(content, null, 2),
  )
}

describe('lock-step-refs-resolve', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    state.setRepoRoot?.(os.tmpdir())
  })

  it('registers entrypoint with runMain when imported as main module', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'native')
    assert.match(entry.meta.help ?? '', /--root <dir>/)

    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    process.argv = ['node', 'lock-step-refs-resolve.mts', '--quiet']
    entry.fn()
    assert.equal(process.exitCode, undefined)
  })

  it('loadConfig handles missing, unreadable, invalid JSON, and malformed shapes', t => {
    const missingRoot = makeTempDir(t)
    assert.equal(loadConfig(missingRoot), undefined)

    // Directory at config path causes readFileSync to fail (EISDIR).
    const dirConfigRoot = makeTempDir(t)
    mkdirSync(path.join(dirConfigRoot, '.config/repo/lock-step-refs.json'), {
      recursive: true,
    })
    assert.throws(
      () => loadConfig(dirConfigRoot),
      /failed to read \.config\/repo\/lock-step-refs\.json:/,
    )

    const invalidJsonRoot = makeTempDir(t)
    writeConfig(invalidJsonRoot, '{invalid')
    assert.throws(
      () => loadConfig(invalidJsonRoot),
      /\.config\/repo\/lock-step-refs\.json is not valid JSON:/,
    )

    const nonObjectRoot = makeTempDir(t)
    writeConfig(nonObjectRoot, 'null')
    assert.throws(
      () => loadConfig(nonObjectRoot),
      /\.config\/repo\/lock-step-refs\.json must be a JSON object/,
    )

    const missingRootsRoot = makeTempDir(t)
    writeConfig(missingRootsRoot, { scan: [], extensions: [] })
    assert.throws(
      () => loadConfig(missingRootsRoot),
      /missing required "roots" object/,
    )

    const missingScanRoot = makeTempDir(t)
    writeConfig(missingScanRoot, { roots: {}, extensions: [] })
    assert.throws(
      () => loadConfig(missingScanRoot),
      /missing required "scan" array/,
    )

    const missingExtRoot = makeTempDir(t)
    writeConfig(missingExtRoot, { roots: {}, scan: [] })
    assert.throws(
      () => loadConfig(missingExtRoot),
      /missing required "extensions" array/,
    )

    const validRoot = makeTempDir(t)
    const cfg = {
      roots: { Go: ['packages/go/src'] },
      scan: ['packages'],
      extensions: ['.ts', '.go'],
    }
    writeConfig(validRoot, cfg)
    assert.deepEqual(loadConfig(validRoot), cfg)
  })

  it('walk skips missing dirs, SKIP_DIRS, broken symlinks, and non-matching extensions', t => {
    const root = makeTempDir(t)
    assert.deepEqual(walk(path.join(root, 'missing'), ['.ts']), [])

    const kept = writeRepoFile(root, 'src/nested/a.ts', '// a\n')
    writeRepoFile(root, 'src/ignored.txt', 'doc\n')
    writeRepoFile(root, 'src/dist/skip.ts', '// skip\n')
    writeRepoFile(root, 'src/vendor/skip.ts', '// skip\n')
    symlinkSync(
      path.join(root, 'does-not-exist'),
      path.join(root, 'src/broken.ts'),
    )

    assert.deepEqual(walk(path.join(root, 'src'), ['.ts']), [kept])
  })

  it('resolveRef distinguishes unknown languages, repo-relative hits, lang-root hits, and missing paths', t => {
    const root = makeTempDir(t)
    const config = {
      roots: {
        Go: ['packages/go/src'],
        Rust: ['packages/rust/crates'],
        Empty: [],
      },
      scan: ['packages'],
      extensions: ['.ts', '.go', '.rs'],
    }
    writeRepoFile(root, 'shared/common.go', '// common\n')
    writeRepoFile(root, 'packages/rust/crates/parser/lib.rs', '// lib\n')

    assert.deepEqual(resolveRef(config, root, 'Zig', 'a.zig'), {
      found: false,
      knownLang: false,
    })
    assert.deepEqual(resolveRef(config, root, 'Empty', 'a.txt'), {
      found: false,
      knownLang: false,
    })
    assert.deepEqual(resolveRef(config, root, 'Go', 'shared/common.go'), {
      found: true,
      knownLang: true,
    })
    assert.deepEqual(resolveRef(config, root, 'Rust', 'parser/lib.rs'), {
      found: true,
      knownLang: true,
    })
    assert.deepEqual(resolveRef(config, root, 'Go', 'missing.go'), {
      found: false,
      knownLang: true,
    })
  })

  it('scanFile handles unreadable files, sentence punctuation, valid refs, unknown-lang, and path-not-found', t => {
    const root = makeTempDir(t)
    const config = {
      roots: {
        Go: ['lang/go'],
        Rust: ['lang/rust'],
      },
      scan: ['lang'],
      extensions: ['.ts', '.go', '.rs'],
    }
    assert.deepEqual(scanFile(path.join(root, 'missing.ts'), config, root), [])

    writeRepoFile(root, 'lang/go/parser.go', '// parser\n')
    writeRepoFile(root, 'lang/rust/src/lib.rs', '// lib\n')

    const sourceFile = writeRepoFile(
      root,
      'lang/ts/index.ts',
      [
        '// Lock-step note: rationale only',
        '// Lock-step with Go: helper_name.',
        '// Lock-step with Go: parser.go:10-25',
        '// Lock-step from Rust: src/lib.rs:42',
        '// Lock-step with Zig: missing.zig',
        '// Lock-step from Go: gone.go',
      ].join('\r\n'),
    )

    assert.deepEqual(scanFile(sourceFile, config, root), [
      {
        file: sourceFile,
        line: 5,
        lang: 'Zig',
        refPath: 'missing.zig',
        reason: 'unknown-lang',
      },
      {
        file: sourceFile,
        line: 6,
        lang: 'Go',
        refPath: 'gone.go',
        reason: 'path-not-found',
      },
    ])
  })

  it('formatFindings groups findings by file and formats unknown-lang vs path-not-found', () => {
    const formatted = formatFindings(
      [
        {
          file: '/repo/src/a.ts',
          line: 3,
          lang: 'Zig',
          refPath: 'a.zig',
          reason: 'unknown-lang',
        },
        {
          file: '/repo/src/a.ts',
          line: 7,
          lang: 'Go',
          refPath: 'b.go',
          reason: 'path-not-found',
        },
        {
          file: '/repo/src/b.ts',
          line: 1,
          lang: 'Rust',
          refPath: 'c.rs',
          reason: 'path-not-found',
        },
      ],
      '/repo',
    )

    assert.equal(
      formatted,
      [
        '',
        'src/a.ts:',
        '  L3: Lock-step Zig — unknown <Lang> token "Zig" (add to .config/repo/lock-step-refs.json roots)',
        '  L7: Lock-step Go — path not found: b.go',
        '',
        'src/b.ts:',
        '  L1: Lock-step Rust — path not found: c.rs',
      ].join('\n'),
    )
  })

  it('main handles absent config, invalid config, clean runs, and stale findings across flags', t => {
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    // 1. Config absent without --quiet (uses mocked REPO_ROOT fallback)
    const emptyRoot = makeTempDir(t)
    state.setRepoRoot?.(emptyRoot)
    process.argv = ['node', 'lock-step-refs-resolve.mts']
    main()
    assert.match(stdoutChunks.join(''), /opt-in gate disabled, exiting clean/)
    assert.equal(process.exitCode, undefined)

    // 2. Invalid config -> stderr + exitCode 2
    stdoutChunks.length = 0
    stderrChunks.length = 0
    const badRoot = makeTempDir(t)
    writeConfig(badRoot, '{broken')
    process.argv = ['node', 'lock-step-refs-resolve.mts', '--root', badRoot]
    main()
    assert.equal(process.exitCode, 2)
    assert.match(stderrChunks.join(''), /check-lock-step-refs-resolve:/)

    // 3. Clean repo with missing scan dir, --quiet, and --json
    process.exitCode = undefined
    stdoutChunks.length = 0
    stderrChunks.length = 0
    const cleanRoot = makeTempDir(t)
    writeConfig(cleanRoot, {
      roots: { Go: ['src/go'], TS: ['src/ts'] },
      scan: ['src/absent', 'src'],
      extensions: ['.ts', '.go'],
    })
    writeRepoFile(cleanRoot, 'src/go/ok.go', '// Lock-step from TS: ok.ts\n')
    writeRepoFile(cleanRoot, 'src/ts/ok.ts', '// Lock-step with Go: ok.go\n')

    process.argv = ['node', 'lock-step-refs-resolve.mts', '--root', cleanRoot]
    main()
    assert.equal(process.exitCode, undefined)
    assert.match(stdoutChunks.join(''), /scanned 2 files — clean/)

    stdoutChunks.length = 0
    process.argv = [
      'node',
      'lock-step-refs-resolve.mts',
      '--root',
      cleanRoot,
      '--quiet',
    ]
    main()
    assert.equal(stdoutChunks.length, 0)

    stdoutChunks.length = 0
    process.argv = [
      'node',
      'lock-step-refs-resolve.mts',
      '--root',
      cleanRoot,
      '--json',
    ]
    main()
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), [])

    // 4. Stale references in text mode and --json mode -> exitCode 1
    const staleRoot = makeTempDir(t)
    writeConfig(staleRoot, {
      roots: { Go: ['src/go'] },
      scan: ['src'],
      extensions: ['.ts'],
    })
    writeRepoFile(
      staleRoot,
      'src/a.ts',
      '// Lock-step with Go: missing.go:1-5\n',
    )

    stderrChunks.length = 0
    process.exitCode = undefined
    process.argv = ['node', 'lock-step-refs-resolve.mts', '--root', staleRoot]
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      stderrChunks.join(''),
      /1 stale reference\(s\) across 1 scanned files/,
    )
    assert.match(stderrChunks.join(''), /path not found: missing\.go/)

    stdoutChunks.length = 0
    stderrChunks.length = 0
    process.exitCode = undefined
    process.argv = [
      'node',
      'lock-step-refs-resolve.mts',
      '--root',
      staleRoot,
      '--json',
    ]
    main()
    assert.equal(process.exitCode, 1)
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), [
      {
        file: 'src/a.ts',
        line: 1,
        lang: 'Go',
        refPath: 'missing.go',
        reason: 'path-not-found',
      },
    ])
  })
})

import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  LOCKSTEP_MIRRORS_BEGIN,
  LOCKSTEP_MIRRORS_END,
} from '../../../../.vowen/scripts/lockstep/mirror-globs.mts'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/lockstep-mirror-markers-are-declared.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const DEBUG_URL = new URL(
  '../../../../.vowen/scripts/check/debug.mts',
  import.meta.url,
).href
const CHILD_PROCESS_URL = new URL(
  '../../../../.vowen/scripts/process/child-process.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-lockstep-mirror-check-'),
)

interface LogEntry {
  level: 'error' | 'log'
  message: string
}

interface DebugEntry {
  args: unknown[]
  ns: string
}

interface SpawnSyncResult {
  status: number | null
  stdout: unknown
}

interface MockState {
  debugCalls: DebugEntry[]
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => SpawnSyncResult
}

const MOCK_KEY = Symbol.for('vowen.test.lockstepMirrorMarkersMocks')
const mockState: MockState = {
  debugCalls: [],
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
  spawnSyncImpl: () => ({ status: 1, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?lockstep-mirror-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.lockstepMirrorMarkersMocks')]
          export const REPO_ROOT = state.repoRoot
          export const CONFIG_VOWEN_DIR = path.join(state.repoRoot, '.config', 'vowen')
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepMirrorMarkersMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            error: message => state.logs.push({ level: 'error', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepMirrorMarkersMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepMirrorMarkersMocks')]
          export function spawnSync(command, args, options) {
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepMirrorMarkersMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === CHILD_PROCESS_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  declaredMirrorsIfEnrolled,
  findBlockDrift,
  findIllegalDisables,
  findUndeclaredMarkers,
  findUnprotectedMirrors,
  main,
  report,
  scanMarkedFiles,
} =
  await import('../../../../.vowen/scripts/check/lockstep-mirror-markers-are-declared.mts')

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

function resetTmpRepo(): void {
  rmSync(tmpRoot, { force: true, recursive: true })
  mkdirSync(tmpRoot, { recursive: true })
}

function writeManifest(
  rows: ReadonlyArray<{
    id: string
    local: string
    mirror: boolean
    sha: string
    upstreamPath: string
  }>,
): string {
  const manifestPath = path.join(tmpRoot, 'lockstep.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      rows: rows.map(row => ({
        deviations: ['verbatim mirror'],
        forked_at_sha: row.sha,
        id: row.id,
        kind: 'file-fork',
        local: row.local,
        mirror: row.mirror,
        upstream: 'up',
        upstream_path: row.upstreamPath,
      })),
      upstreams: {
        up: {
          repo: 'https://example.com/upstream.git',
          submodule: 'vendor/upstream',
        },
      },
    }),
    'utf8',
  )
  return manifestPath
}

function writePrettierignore(globs: readonly string[]): void {
  const target = path.join(tmpRoot, '.config', 'vowen', '.prettierignore')
  mkdirSync(path.dirname(target), { recursive: true })
  const lines = [LOCKSTEP_MIRRORS_BEGIN, ...globs, LOCKSTEP_MIRRORS_END]
  writeFileSync(target, `${lines.join('\n')}\n`, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('lockstep-mirror-markers-are-declared', () => {
  const originalExitCode = process.exitCode
  const originalArgv = process.argv

  afterEach(() => {
    process.exitCode = originalExitCode
    process.argv = originalArgv
    mockState.logs.length = 0
    mockState.debugCalls.length = 0
    mockState.spawnSyncImpl = () => ({ status: 1, stdout: '' })
    resetTmpRepo()
  })

  it('findUndeclaredMarkers catches missing rows, upstream path mismatches, and sha mismatches', () => {
    const mirrors = [
      {
        id: 'mirror-1',
        local: 'src/a.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/a.ts',
      },
    ]
    const marked = [
      {
        file: 'src\\a.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/a.ts',
      },
      {
        file: 'src/unlisted.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/unlisted.ts',
      },
    ]
    const missingRow = findUndeclaredMarkers(marked, mirrors)
    assert.equal(missingRow.length, 1)
    assert.equal(missingRow[0]?.file, 'src/unlisted.mts')
    assert.match(missingRow[0]?.message ?? '', /no `file-fork` row/)

    const drift = findUndeclaredMarkers(
      [
        {
          file: 'src/a.mts',
          sha: SHA_B,
          upstreamPath: 'pkg/other.ts',
        },
      ],
      mirrors,
    )
    assert.equal(drift.length, 2)
    assert.match(drift[0]?.message ?? '', /upstream path/)
    assert.match(drift[1]?.message ?? '', /marker sha/)
  })

  it('findUnprotectedMirrors catches missing header markers and missing prettierignore globs', () => {
    const mirrors = [
      {
        id: 'ok',
        local: 'src/ok.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/ok.ts',
      },
      {
        id: 'unmarked',
        local: 'src/unmarked.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/unmarked.ts',
      },
      {
        id: 'unignored',
        local: 'src/unignored.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/unignored.ts',
      },
    ]
    const markedByLocal = new Map([
      [
        'src/ok.mts',
        { file: 'src/ok.mts', sha: SHA_A, upstreamPath: 'pkg/ok.ts' },
      ],
      [
        'src/unignored.mts',
        {
          file: 'src/unignored.mts',
          sha: SHA_A,
          upstreamPath: 'pkg/unignored.ts',
        },
      ],
    ])
    const prettierGlobs = new Set(['**/src/ok.mts', '**/src/unmarked.mts'])

    const violations = findUnprotectedMirrors(
      mirrors,
      markedByLocal,
      prettierGlobs,
    )
    assert.equal(violations.length, 2)
    assert.match(violations[0]?.message ?? '', /missing the/)
    assert.match(violations[1]?.message ?? '', /no `\*\*\/src\/unignored\.mts`/)
  })

  it('findBlockDrift checks missing blocks, missing globs, stray globs, and clean matches', () => {
    assert.deepEqual(findBlockDrift(undefined, []), [])
    const missingBlock = findBlockDrift(undefined, ['**/src/a.mts'])
    assert.equal(missingBlock.length, 1)
    assert.match(missingBlock[0]?.message ?? '', /has no `# BEGIN/)

    assert.deepEqual(
      findBlockDrift(
        ['**/src/b.mts', '**/src/a.mts'],
        ['**/src/a.mts', '**/src/b.mts'],
      ),
      [],
    )

    const drift = findBlockDrift(['**/src/stray.mts'], ['**/src/want.mts'])
    assert.equal(drift.length, 2)
    assert.match(drift[0]?.message ?? '', /missing `\*\*\/src\/want\.mts`/)
    assert.match(drift[1]?.message ?? '', /stray `\*\*\/src\/stray\.mts`/)
  })

  it('findIllegalDisables permits exempt rules and next-line disables while rejecting non-exempt file-scope disables', () => {
    const cleanSource = [
      `// @lockstep-mirror pkg/a.ts @ ${SHA_A}`,
      '/* oxlint-disable curly vowen/max-file-lines */',
      '// oxlint-disable-next-line no-console',
      'const x = 1',
    ].join('\n')
    assert.deepEqual(findIllegalDisables('src/a.mts', cleanSource), [])

    const dirtySource = [
      '/* oxlint-disable no-console curly */',
      '// oxlint-disable vowen/non-exempt',
    ].join('\n')
    const violations = findIllegalDisables('src/a.mts', dirtySource)
    assert.equal(violations.length, 2)
    assert.match(violations[0]?.message ?? '', /no-console/)
    assert.match(violations[1]?.message ?? '', /vowen\/non-exempt/)
  })

  it('declaredMirrorsIfEnrolled returns empty for absent manifest and collects mirror:true rows when present', () => {
    assert.deepEqual(
      declaredMirrorsIfEnrolled(path.join(tmpRoot, 'missing.json')),
      [],
    )

    const manifestPath = writeManifest([
      {
        id: 'mirror-yes',
        local: 'src/yes.mts',
        mirror: true,
        sha: SHA_A,
        upstreamPath: 'pkg/yes.ts',
      },
      {
        id: 'mirror-no',
        local: 'src/no.mts',
        mirror: false,
        sha: SHA_B,
        upstreamPath: 'pkg/no.ts',
      },
    ])
    assert.deepEqual(declaredMirrorsIfEnrolled(manifestPath), [
      {
        id: 'mirror-yes',
        local: 'src/yes.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/yes.ts',
      },
    ])
  })

  it('scanMarkedFiles parses header markers from existing grep candidates and ignores missing or body-only files', () => {
    mockState.spawnSyncImpl = () => ({ status: 1, stdout: undefined })
    assert.deepEqual(scanMarkedFiles(tmpRoot), [])

    mkdirSync(path.join(tmpRoot, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'src', 'valid.mts'),
      `// @lockstep-mirror pkg/valid.ts @ ${SHA_A}\nexport const ok = 1\n`,
      'utf8',
    )
    writeFileSync(
      path.join(tmpRoot, 'src', 'body-only.mts'),
      `export const text = '// @lockstep-mirror pkg/body.ts @ ${SHA_A}'\n`,
      'utf8',
    )
    mockState.spawnSyncImpl = () => ({
      status: 0,
      stdout: 'src/missing.mts\nsrc/body-only.mts\nsrc/valid.mts\n',
    })

    assert.deepEqual(scanMarkedFiles(tmpRoot), [
      {
        file: 'src/valid.mts',
        sha: SHA_A,
        upstreamPath: 'pkg/valid.ts',
      },
    ])
  })

  it('report logs file error and message log for each violation', () => {
    report([
      { file: 'a.mts', message: 'msg a' },
      { file: 'b.mts', message: 'msg b' },
    ])
    assert.deepEqual(mockState.logs, [
      { level: 'error', message: '  a.mts' },
      { level: 'log', message: '    msg a' },
      { level: 'error', message: '  b.mts' },
      { level: 'log', message: '    msg b' },
    ])
  })

  it('main passes cleanly when unenrolled, enrolled with 1 or 2 mirrors, and respects --quiet', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // Unenrolled, no .prettierignore, non-quiet
    process.argv = ['node', TARGET_PATH]
    process.exitCode = 0
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.debugCalls, [
      {
        args: [
          'lockstep-mirror markers are declared (no lockstep manifest — nothing to declare).',
        ],
        ns: 'vowen:check',
      },
    ])

    // Unenrolled with --quiet suppresses debug log
    mockState.debugCalls.length = 0
    process.argv = ['node', TARGET_PATH, '--quiet']
    main()
    assert.deepEqual(mockState.debugCalls, [])

    // Enrolled with 1 mirror (singular grammar)
    process.argv = ['node', TARGET_PATH]
    mkdirSync(path.join(tmpRoot, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'src', 'one.mts'),
      `// @lockstep-mirror pkg/one.ts @ ${SHA_A}\n/* oxlint-disable curly */\n`,
      'utf8',
    )
    writeManifest([
      {
        id: 'm1',
        local: 'src/one.mts',
        mirror: true,
        sha: SHA_A,
        upstreamPath: 'pkg/one.ts',
      },
    ])
    writePrettierignore(['**/src/one.mts'])
    mockState.spawnSyncImpl = () => ({ status: 0, stdout: 'src/one.mts\n' })
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.debugCalls, [
      {
        args: ['lockstep-mirror markers are declared (1 mirror).'],
        ns: 'vowen:check',
      },
    ])

    // Enrolled with 2 mirrors (plural grammar)
    mockState.debugCalls.length = 0
    writeFileSync(
      path.join(tmpRoot, 'src', 'two.mts'),
      `// @lockstep-mirror pkg/two.ts @ ${SHA_B}\n`,
      'utf8',
    )
    writeManifest([
      {
        id: 'm1',
        local: 'src/one.mts',
        mirror: true,
        sha: SHA_A,
        upstreamPath: 'pkg/one.ts',
      },
      {
        id: 'm2',
        local: 'src/two.mts',
        mirror: true,
        sha: SHA_B,
        upstreamPath: 'pkg/two.ts',
      },
    ])
    writePrettierignore(['**/src/one.mts', '**/src/two.mts'])
    mockState.spawnSyncImpl = () => ({
      status: 0,
      stdout: 'src/one.mts\nsrc/two.mts\n',
    })
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.debugCalls, [
      {
        args: ['lockstep-mirror markers are declared (2 mirrors).'],
        ns: 'vowen:check',
      },
    ])
  })

  it('main reports singular and plural violations and sets process.exitCode = 1', () => {
    mkdirSync(path.join(tmpRoot, 'src'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'src', 'one.mts'),
      `// @lockstep-mirror pkg/one.ts @ ${SHA_A}\n// oxlint-disable no-console\n`,
      'utf8',
    )
    writeManifest([
      {
        id: 'm1',
        local: 'src/one.mts',
        mirror: true,
        sha: SHA_A,
        upstreamPath: 'pkg/one.ts',
      },
    ])
    writePrettierignore(['**/src/one.mts'])
    mockState.spawnSyncImpl = () => ({ status: 0, stdout: 'src/one.mts\n' })

    process.exitCode = 0
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(
      mockState.logs[0]?.message,
      'lockstep-mirror-markers-are-declared: 1 violation.',
    )

    // Plural violations (missing prettierignore + illegal disable)
    mockState.logs.length = 0
    process.exitCode = 0
    writePrettierignore([])
    main()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.logs[0]?.message ?? '', /3 violations\.$/)
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = nodeSpawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /lockstep-mirror-markers-are-declared\.mts/)
  })
})

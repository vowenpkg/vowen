import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResult {
  status: number | null
  stdout?: string | undefined
}

interface SecurityPrimitivesMockState {
  debugs: Array<[string, string]>
  fails: string[]
  gitCalls: Array<{ args: readonly string[]; cwd: string }>
  gitResult: GitSyncResult
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.securityPrimitivesHaveConsumers')
const state: SecurityPrimitivesMockState = {
  debugs: [],
  fails: [],
  gitCalls: [],
  gitResult: { status: 0, stdout: '' },
  isMain: true,
  logs: [],
  repoRoot: '',
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/security-primitives-have-consumers.mts'),
).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sphc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.securityPrimitivesHaveConsumers')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:sphc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.securityPrimitivesHaveConsumers')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              log: msg => s.logs.push(msg),
              warn: msg => s.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:sphc-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.securityPrimitivesHaveConsumers')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:sphc-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.securityPrimitivesHaveConsumers')]
          export function gitSync(args, opts) {
            s.gitCalls.push({ args, cwd: opts?.cwd ?? '' })
            return s.gitResult
          }
        `,
      }
    }
    if (url === 'mock:sphc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.securityPrimitivesHaveConsumers')].isMain
          }
        `,
      }
    }
    if (url === 'mock:sphc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.securityPrimitivesHaveConsumers')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sphc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sphc-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:sphc-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:sphc-git' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sphc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sphc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  AMBIGUOUS_TERMS,
  DENSE_ANNOTATION_SCORE,
  MAX_INHERITING_EXPORTS,
  MIN_ANNOTATION_SCORE,
  NAMED_THREATS,
  callableSource,
  compileTermMatcher,
  docCommentAbove,
  extractDeclarations,
  extractFileHeader,
  isConsumerPath,
  isSecurityAnnotated,
  isSourceCandidatePath,
  readDispositionNote,
  scanSecurityPrimitives,
  scoreSecurityAnnotation,
  tallyIdentifiers,
  trackedRepoFiles,
} =
  await import('../../../../.vowen/scripts/check/security-primitives-have-consumers.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sphc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('security-primitives-have-consumers', () => {
  afterEach(() => {
    state.debugs = []
    state.fails = []
    state.gitCalls = []
    state.gitResult = { status: 0, stdout: '' }
    state.logs = []
    state.warns = []
    process.exitCode = undefined
  })

  it('compileTermMatcher enforces leading word boundary and case-insensitivity', () => {
    const rce = compileTermMatcher('rce\\b')
    assert.equal(rce.test('Prevents RCE in handlers.'), true)
    assert.equal(rce.test('Reads from untrusted sources.'), false)

    const shadowBin = compileTermMatcher('shadow.?bins?\\b')
    assert.equal(shadowBin.test('Rejects shadow-bins on PATH.'), true)
    assert.equal(shadowBin.test('Uses shadow binary feature.'), false)
  })

  it('scoreSecurityAnnotation weights named threats and ambiguous terms', () => {
    assert.ok(NAMED_THREATS.length > 0)
    assert.ok(AMBIGUOUS_TERMS.length > 0)
    assert.equal(DENSE_ANNOTATION_SCORE, MIN_ANNOTATION_SCORE * 2)

    assert.equal(scoreSecurityAnnotation('Ordinary helper function.'), 0)
    assert.equal(scoreSecurityAnnotation('Binds to loopback interface.'), 1)
    assert.equal(
      scoreSecurityAnnotation('Sanitizes untrusted loopback payloads.'),
      3,
    )
    assert.equal(
      scoreSecurityAnnotation('Guards against SSRF.'),
      MIN_ANNOTATION_SCORE,
    )
    assert.equal(
      scoreSecurityAnnotation(
        'Blocks SSRF and path traversal from untrusted loopback callers.',
      ),
      6,
    )
  })

  it('extractFileHeader reads leading line or block comments and skips bare code', () => {
    assert.equal(
      extractFileHeader('  // Line 1\n// Line 2\nexport const x = 1\n'),
      '  // Line 1\n// Line 2\n',
    )
    assert.equal(
      extractFileHeader('\n/* Block header */\nexport const x = 1\n'),
      '\n/* Block header */',
    )
    assert.equal(extractFileHeader('export const x = 1\n'), '')
  })

  it('docCommentAbove extracts block doc directly above and skips notes or c8 pragmas', () => {
    assert.equal(docCommentAbove(['export const a = 1'], 0), '')
    assert.equal(
      docCommentAbove(['/** stale */', '', 'export const a = 1'], 2),
      '',
    )
    assert.equal(
      docCommentAbove(['const prev = 1', 'export const a = 1'], 1),
      '',
    )
    assert.equal(
      docCommentAbove(
        [
          '/**',
          ' * Guards SSRF.',
          ' */',
          '// local note',
          '/* c8 ignore next */',
          'export function checkUrl() {}',
        ],
        5,
      ),
      '/**\n * Guards SSRF.\n */',
    )
    assert.equal(docCommentAbove(['unclosed */', 'export const a = 1'], 1), '')
  })

  it('extractDeclarations captures exported declarations across kinds', () => {
    const src = [
      '/** Class doc */',
      'export class Guard {}',
      '',
      '/** Const doc */',
      'export const LIMIT = 10',
      '',
      'export async function runCheck() {}',
      'export interface Policy { ok: boolean }',
      'export let mutableFlag = false',
      'export type Mode = "strict"',
      'export { Guard }',
      '  export const indented = 1',
    ].join('\r\n')

    const decls = extractDeclarations(src)
    assert.deepEqual(decls, [
      { doc: '/** Class doc */', kind: 'class', line: 2, symbol: 'Guard' },
      { doc: '/** Const doc */', kind: 'const', line: 5, symbol: 'LIMIT' },
      { doc: '', kind: 'function', line: 7, symbol: 'runCheck' },
      { doc: '', kind: 'interface', line: 8, symbol: 'Policy' },
      { doc: '', kind: 'let', line: 9, symbol: 'mutableFlag' },
      { doc: '', kind: 'type', line: 10, symbol: 'Mode' },
    ])
  })

  it('isSecurityAnnotated applies tag, dense, paired, and inheriting thresholds', () => {
    assert.equal(
      isSecurityAnnotated({
        declaredExports: 20,
        doc: '/** @security */',
        header: '',
      }),
      true,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: 20,
        doc: '',
        header: '// @security',
      }),
      true,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: 20,
        doc: '/** Blocks SSRF against cloud metadata and link-local addresses. */',
        header: '',
      }),
      true,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: 20,
        doc: '/** Prevents SSRF. */',
        header: '// Rejects untrusted requests.',
      }),
      true,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: 1,
        doc: '/** Prevents SSRF. */',
        header: '// Ordinary helpers.',
      }),
      false,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: MAX_INHERITING_EXPORTS,
        doc: '/** Validates loopback target. */',
        header: '// Protects against SSRF.',
      }),
      true,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: MAX_INHERITING_EXPORTS + 1,
        doc: '/** Validates loopback target. */',
        header: '// Protects against SSRF.',
      }),
      false,
    )
    assert.equal(
      isSecurityAnnotated({
        declaredExports: 1,
        doc: '/** Formats string. */',
        header: '// Blocks SSRF and path traversal.',
      }),
      false,
    )
  })

  it('readDispositionNote requires a reasoned note of sufficient length', () => {
    assert.equal(
      readDispositionNote(
        '/**\n * @unused No internal consumers; exercised by unit tests.\n */',
      ),
      'No internal consumers; exercised by unit tests.',
    )
    assert.equal(
      readDispositionNote(
        '/**\n * @security-disposition Published API — caller lives in downstream repo.\n */',
      ),
      'Published API — caller lives in downstream repo.',
    )
    assert.equal(readDispositionNote('/** @unused */'), undefined)
    assert.equal(readDispositionNote('/** @unused short */'), undefined)
    assert.equal(readDispositionNote('/** Regular doc */'), undefined)
  })

  it('callableSource strips comments and barrel lines while preserving URLs and calls', () => {
    const src = [
      '/* block comment with guardFn() */',
      "export * from './guards.mts'",
      "export { guardFn } from './guards.mts'",
      'const endpoint = "https://example.com/api" // trailing comment guardFn()',
      'export function handler() {',
      '  return guardFn(endpoint)',
      '}',
    ].join('\n')

    const stripped = callableSource(src)
    assert.equal(stripped.includes('https://example.com/api'), true)
    assert.equal(stripped.includes('trailing comment'), false)
    assert.equal(stripped.includes('block comment'), false)
    assert.equal(stripped.includes("from './guards.mts'"), false)
    assert.equal(stripped.includes('return guardFn(endpoint)'), true)
  })

  it('tallyIdentifiers handles empty text and counts word frequencies', () => {
    assert.equal(tallyIdentifiers('   123 + 456;  ').size, 0)
    const counts = tallyIdentifiers('alpha beta alpha gamma alpha beta')
    assert.equal(counts.get('alpha'), 3)
    assert.equal(counts.get('beta'), 2)
    assert.equal(counts.get('gamma'), 1)
  })

  it('isSourceCandidatePath and isConsumerPath classify repo paths accurately', () => {
    assert.equal(isSourceCandidatePath('src/gate.ts'), true)
    assert.equal(isSourceCandidatePath('lib/gate.mts'), true)
    assert.equal(isSourceCandidatePath('packages/core/src/gate.js'), true)
    assert.equal(isSourceCandidatePath('packages/core/lib/gate.mjs'), true)
    assert.equal(isSourceCandidatePath('scripts/repo/gate.cts'), true)
    assert.equal(isSourceCandidatePath('src/gate.cjs'), true)
    assert.equal(isSourceCandidatePath('.config/vowen/gate.ts'), false)
    assert.equal(isSourceCandidatePath('scripts/vowen/gate.ts'), false)
    assert.equal(isSourceCandidatePath('template/src/gate.ts'), false)
    assert.equal(isSourceCandidatePath('apps/web/src/gate.ts'), false)
    assert.equal(isSourceCandidatePath('src/gate.test.ts'), false)
    assert.equal(isSourceCandidatePath('src/__tests__/gate.ts'), false)
    assert.equal(isSourceCandidatePath('src/gate.d.ts'), false)
    assert.equal(isSourceCandidatePath('src/readme.md'), false)

    assert.equal(isConsumerPath('apps/web/src/gate.ts'), true)
    assert.equal(isConsumerPath('.vowen/scripts/helper.mts'), true)
    assert.equal(isConsumerPath('test/gate.test.ts'), false)
    assert.equal(isConsumerPath('src/fixtures/sample.ts'), false)
    assert.equal(isConsumerPath('src/types.d.ts'), false)
    assert.equal(isConsumerPath('docs/guide.md'), false)
  })

  it('trackedRepoFiles parses git ls-files stdout and handles failures', () => {
    state.gitResult = { status: 1, stdout: 'src/ignored.ts\n' }
    assert.deepEqual(trackedRepoFiles('/tmp/fake-repo'), [])

    state.gitResult = { status: 0, stdout: undefined }
    assert.deepEqual(trackedRepoFiles('/tmp/fake-repo'), [])

    state.gitResult = {
      status: 0,
      stdout: '  src/a.ts \r\n\r\n  lib/b.mts  \n',
    }
    assert.deepEqual(trackedRepoFiles('/tmp/fake-repo'), [
      'src/a.ts',
      'lib/b.mts',
    ])
    assert.deepEqual(state.gitCalls[0], {
      args: ['ls-files'],
      cwd: '/tmp/fake-repo',
    })
  })

  it('scanSecurityPrimitives detects dormant primitives and respects callers, self-uses, and dispositions', t => {
    const dir = makeTempDir(t)

    writeFile(
      path.join(dir, 'src/security.ts'),
      [
        '// Security module blocking SSRF and path traversal.',
        '',
        '/** @security Prevents SSRF in outbound fetches. */',
        'export function wiredExternally() {}',
        '',
        '/** @security Rejects path traversal escapes. */',
        'export function wiredInternally() {}',
        '',
        'export function entryPoint() {',
        '  return wiredInternally()',
        '}',
        '',
        '/** @security @unused Tested only directly; waiting for route wiring. */',
        'export function disposedGuard() {}',
        '',
        '/** @security Prevents shadow-bin resolution hijacks. */',
        'export function dormantGuard() {}',
        '',
        '/** Plain helper without threat annotation. */',
        'export function ordinaryHelper() {}',
      ].join('\n'),
    )
    writeFile(
      path.join(dir, 'src/index.ts'),
      "export { dormantGuard } from './security.ts'\n",
    )
    writeFile(
      path.join(dir, 'apps/server.ts'),
      [
        "import { wiredExternally } from '../src/security.ts'",
        '// Mentioning dormantGuard in a comment does not wire it.',
        'wiredExternally()',
      ].join('\n'),
    )
    writeFile(
      path.join(dir, 'test/security.test.ts'),
      [
        "import { dormantGuard } from '../src/security.ts'",
        'dormantGuard()',
      ].join('\n'),
    )

    const scan = scanSecurityPrimitives(dir, [
      'src/security.ts',
      'src/index.ts',
      'apps/server.ts',
      'test/security.test.ts',
      'src/missing-file.ts',
    ])

    assert.equal(scan.candidates, 4)
    assert.deepEqual(scan.dormant, [
      { file: 'src/security.ts', line: 17, symbol: 'dormantGuard' },
    ])
  })

  it('main handles zero candidates, all-wired pass, and dormant primitive failures', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')

    // Case 1: 0 security-annotated exports resolved (warns, not a pass)
    const emptyDir = makeTempDir(t)
    writeFile(path.join(emptyDir, 'src/plain.ts'), 'export const answer = 42\n')
    state.setRepoRoot!(emptyDir)
    state.gitResult = { status: 0, stdout: 'src/plain.ts\n' }
    entry.fn()
    assert.equal(state.warns.length, 1)
    assert.match(state.warns[0]!, /0 security-annotated exports resolved/)
    assert.equal(state.logs.length, 2)
    assert.equal(process.exitCode, undefined)

    // Case 2: All annotated exports have callers
    state.warns = []
    state.logs = []
    const cleanDir = makeTempDir(t)
    writeFile(
      path.join(cleanDir, 'src/guard.ts'),
      '/** @security Prevents SSRF. */\nexport function checkUrl() {}\n',
    )
    writeFile(
      path.join(cleanDir, 'src/caller.ts'),
      "import { checkUrl } from './guard.ts'\ncheckUrl()\n",
    )
    state.setRepoRoot!(cleanDir)
    state.gitResult = { status: 0, stdout: 'src/guard.ts\nsrc/caller.ts\n' }
    entry.fn()
    assert.equal(state.fails.length, 0)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(state.debugs[0]![1], /all 1 security-annotated export/)
    assert.equal(process.exitCode, undefined)

    // Case 3: Dormant primitive sets exitCode = 1 and logs details
    state.debugs = []
    const dormantDir = makeTempDir(t)
    writeFile(
      path.join(dormantDir, 'src/dormant.ts'),
      '/** @security Blocks RCE. */\nexport function unusedGate() {}\n',
    )
    state.setRepoRoot!(dormantDir)
    state.gitResult = { status: 0, stdout: 'src/dormant.ts\n' }
    entry.fn()
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /1 of 1 security-annotated export/)
    assert.ok(
      state.logs.some(line => line.includes('src/dormant.ts:2 → `unusedGate`')),
    )
    assert.equal(process.exitCode, 1)
  })
})

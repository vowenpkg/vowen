import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GlobListsMockState {
  errors: string[]
  groupDepth: number
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
}

const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-glob-lists-'))
const MOCK_KEY = Symbol.for('vowen.test.globListsAreSorted')
const mockState: GlobListsMockState = {
  errors: [],
  groupDepth: 0,
  isMain: true,
  logs: [],
  repoRoot: tempRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/glob-lists-are-sorted.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:glob-lists-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:glob-lists-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:glob-lists-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:glob-lists-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:glob-lists-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.globListsAreSorted')].repoRoot
        `,
      }
    }
    if (url === 'mock:glob-lists-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.globListsAreSorted')]
          export function getDefaultFormatting() {
            return { indent: 2 }
          }
          export function stringifyWithFormatting(value) {
            return JSON.stringify(value, null, 2) + '\\n'
          }
          export function getDefaultLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.errors.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              step: msg => s.logs.push(String(msg)),
              substep: msg => s.errors.push('  ' + String(msg)),
              warn: msg => s.errors.push(String(msg)),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:glob-lists-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.globListsAreSorted')].isMain
          }
        `,
      }
    }
    if (url === 'mock:glob-lists-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.globListsAreSorted')]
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
  GLOB_LIST_KEYS,
  ORDER_MARKER,
  SCANNED_CONFIGS,
  compareGlobs,
  findGlobLists,
  scanGlobLists,
  scanRepo,
  sortGlobListsInText,
} = await import('../../../../.vowen/scripts/check/glob-lists-are-sorted.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepo, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.errors.length = 0
  mockState.groupDepth = 0
  mockState.logs.length = 0
})

function writeScannedConfig(
  root: string,
  relPath: string,
  content: string,
): string {
  const abs = path.join(root, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

describe('glob-lists-are-sorted', () => {
  it('compareGlobs orders strings by byte/code-unit order', () => {
    assert.equal(compareGlobs('.cache', 'dist'), -1)
    assert.equal(compareGlobs('dist', '.cache'), 1)
    assert.equal(compareGlobs('dist', 'dist'), 0)
    assert.ok(GLOB_LIST_KEYS.includes('ignores'))
    assert.equal(ORDER_MARKER, 'order-matters')
  })

  it('findGlobLists locates multi-entry tracked glob lists and skips single-entry, unclosed, or non-glob lists', () => {
    const sample = [
      '{',
      '  "files": [',
      '    "z.ts",',
      '    "a.ts"',
      '  ],',
      '  "ignores": [ // comment on opener',
      '    // ordinary comment',
      '    "z/**",',
      '    "a/**"',
      '  ],',
      '  exclude: [',
      '    "only-one"',
      '  ],',
      '  globs: [',
      '    # order-matters: re-include after exclude',
      '    "!keep.ts",',
      '    "*.ts",',
      '    { nested: true }',
      '  ],',
      '  "ignore": [',
      '    "unclosed.ts",',
      '    "still-unclosed.ts"',
    ].join('\n')

    const lists = findGlobLists(sample)
    assert.equal(lists.length, 2)
    assert.deepEqual(lists[0], {
      end: 9,
      entries: ['z/**', 'a/**'],
      hasOrderMarker: false,
      key: 'ignores',
      start: 5,
    })
    assert.deepEqual(lists[1], {
      end: 18,
      entries: ['!keep.ts', '*.ts'],
      hasOrderMarker: true,
      key: 'globs',
      start: 13,
    })
  })

  it('scanGlobLists skips order-matters and sorted lists and reports unsorted ones', () => {
    const text = [
      '{',
      '  "ignores": [',
      '    "a/**",',
      '    "b/**"',
      '  ],',
      '  "excludes": [',
      '    // order-matters',
      '    "z/**",',
      '    "a/**"',
      '  ],',
      '  "exclude": [',
      '    "z/**",',
      '    "a/**"',
      '  ]',
      '}',
    ].join('\n')

    const findings = scanGlobLists(text, 'tsconfig.json')
    assert.deepEqual(findings, [
      {
        file: 'tsconfig.json',
        key: 'exclude',
        line: 11,
        saw: ['z/**', 'a/**'],
        sorted: ['a/**', 'z/**'],
      },
    ])
  })

  it('sortGlobListsInText sorts entries while preserving trailing comments, standalone comments, and line-bound commas', () => {
    const input = [
      '{',
      '  "ignores": [',
      '    // section comment stays in place',
      '    "z/**", // z reason',
      '',
      "    'a/**',",
      '    "m/**" // m reason',
      '  ],',
      '  "exclude": [',
      '    // order-matters',
      '    "z/**",',
      '    "a/**"',
      '  ]',
      '}',
    ].join('\n')

    const expected = [
      '{',
      '  "ignores": [',
      '    // section comment stays in place',
      '    "a/**",',
      '',
      "    'm/**' // m reason,",
    ].join('\n')

    // Verify exact preservation: quote and comma belong to the line position.
    const sorted = sortGlobListsInText(input)
    assert.equal(
      sorted,
      [
        '{',
        '  "ignores": [',
        '    // section comment stays in place',
        '    "a/**",',
        '',
        "    'm/**', // m reason",
        '    "z/**" // z reason',
        '  ],',
        '  "exclude": [',
        '    // order-matters',
        '    "z/**",',
        '    "a/**"',
        '  ]',
        '}',
      ].join('\n'),
    )
    assert.notEqual(expected, '')
  })

  it('scanRepo reads existing scanned configs in a root directory and skips missing ones', t => {
    const customRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-glob-scan-'))
    t.after(() => rmSync(customRoot, { recursive: true, force: true }))

    writeScannedConfig(
      customRoot,
      'tsconfig.json',
      ['{', '  "exclude": [', '    "z/**",', '    "a/**"', '  ]', '}'].join(
        '\n',
      ),
    )

    const findings = scanRepo({ root: customRoot })
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.file, 'tsconfig.json')
    assert.deepEqual(findings[0]?.sorted, ['a/**', 'z/**'])
  })

  it('main handles clean, failure, --json, and --fix modes', t => {
    const prevArgv = process.argv
    const tsconfigPath = path.join(tempRepo, 'tsconfig.json')
    t.after(() => {
      process.argv = prevArgv
      rmSync(tsconfigPath, { force: true })
    })

    // 1. Clean repo (no scanned files exist yet)
    process.argv = ['node', 'glob-lists-are-sorted.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(mockState.logs, ['glob lists are sorted'])

    // 2. Clean repo with --json
    mockState.logs.length = 0
    process.argv = ['node', 'glob-lists-are-sorted.mts', '--json']
    let stdoutText = ''
    const stdoutWriteMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutText += String(chunk)
        return true
      },
    )
    t.after(() => stdoutWriteMock.mock.restore())

    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(JSON.parse(stdoutText), { findings: [] })

    // 3. Unsorted config
    writeScannedConfig(
      tempRepo,
      SCANNED_CONFIGS[3]!,
      ['{', '  "exclude": [', '    "z/**",', '    "a/**"', '  ]', '}'].join(
        '\n',
      ),
    )

    // 3a. --json with findings -> exit 1
    stdoutText = ''
    assert.equal(mockState.runMainCalls[0]!.fn(), 1)
    const parsed = JSON.parse(stdoutText) as { findings: unknown[] }
    assert.equal(parsed.findings.length, 1)

    // 3b. Default text output with findings -> exit 1
    process.argv = ['node', 'glob-lists-are-sorted.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 1)
    assert.equal(mockState.groupDepth, 0)
    assert.match(mockState.errors[0]!, /1 glob list\(s\) are not byte-sorted/)
    assert.ok(mockState.errors.some(e => e.includes('saw:  z/**, a/**')))
    assert.ok(mockState.errors.some(e => e.includes('want: a/**, z/**')))

    // 3c. --fix rewrites file in place and returns 0
    process.argv = ['node', 'glob-lists-are-sorted.mts', '--fix']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.ok(
      mockState.logs.some(line =>
        line.includes('sorted glob list(s) in tsconfig.json'),
      ),
    )
    assert.equal(
      readFileSync(tsconfigPath, 'utf8'),
      ['{', '  "exclude": [', '    "a/**",', '    "z/**"', '  ]', '}'].join(
        '\n',
      ),
    )
  })
})

import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/long-doc-sections-are-folded.mts',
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
const MIRROR_REGISTRY_URL = new URL(
  '../../../../.vowen/scripts/fs/mirror/registry.mts',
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

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-long-doc-fold-'))

interface LogEntry {
  level: 'log' | 'warn'
  message: string
}

interface DebugEntry {
  args: unknown[]
  ns: string
}

interface SpawnResult {
  code: number | null
  stdout: unknown
}

interface MockState {
  debugCalls: DebugEntry[]
  logs: LogEntry[]
  readOnlyMirrors: Set<string>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<SpawnResult>
}

const MOCK_KEY = Symbol.for('vowen.test.longDocSectionsFoldedMocks')
const mockState: MockState = {
  debugCalls: [],
  logs: [],
  readOnlyMirrors: new Set(),
  repoRoot: tmpRoot,
  runMainCalls: [],
  spawnImpl: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?long-doc-fold-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.longDocSectionsFoldedMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.longDocSectionsFoldedMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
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
          const state = globalThis[Symbol.for('vowen.test.longDocSectionsFoldedMocks')]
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
          const state = globalThis[Symbol.for('vowen.test.longDocSectionsFoldedMocks')]
          export function spawn(command, args, options) {
            return state.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === `${MIRROR_REGISTRY_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.longDocSectionsFoldedMocks')]
          export function isReadOnlyMirror(filePath) {
            return state.readOnlyMirrors.has(filePath)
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
          const state = globalThis[Symbol.for('vowen.test.longDocSectionsFoldedMocks')]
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
        resolved.url === MIRROR_REGISTRY_URL ||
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
  MAX_UNFOLDED_CODE_LINES,
  MAX_UNFOLDED_LINES,
  findUnfoldedSections,
  longestFence,
  main,
  trackedMarkdown,
} =
  await import('../../../../.vowen/scripts/check/long-doc-sections-are-folded.mts')

function repeatLines(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, idx) => `${prefix} ${idx + 1}`)
}

function makeLongSectionDoc(
  heading = '## Long Section',
  bodyLines = 32,
): string {
  return [heading, ...repeatLines('line', bodyLines)].join('\n')
}

function makeLongCodeBlockDoc(
  heading = '### Code Section',
  codeLines = 22,
): string {
  return [heading, '```ts', ...repeatLines('const x =', codeLines), '```'].join(
    '\n',
  )
}

function resetTmpRepo(): void {
  rmSync(tmpRoot, { force: true, recursive: true })
  mkdirSync(tmpRoot, { recursive: true })
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('long-doc-sections-are-folded', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    mockState.logs.length = 0
    mockState.debugCalls.length = 0
    mockState.readOnlyMirrors.clear()
    mockState.spawnImpl = async () => ({ code: 0, stdout: '' })
    resetTmpRepo()
  })

  it('longestFence computes the longest closed fenced block and ignores unclosed fences', () => {
    assert.equal(longestFence(['plain', 'text'], 0, 2), 0)

    const lines = [
      'intro',
      '```sh',
      'echo 1',
      '```',
      '```ts',
      ...repeatLines('line', 6),
      '```',
      '```js',
      'a()',
      '```',
      '```md',
      'unclosed',
    ]
    assert.equal(longestFence(lines, 0, lines.length), 8)
  })

  it('findUnfoldedSections flags unfolded long sections and long code blocks while respecting folds, allows, and fences', () => {
    assert.equal(MAX_UNFOLDED_LINES, 30)
    assert.equal(MAX_UNFOLDED_CODE_LINES, 20)

    const doc = [
      '# Top Title',
      '## Short With Fake Heading Inside Fence',
      '```md',
      '## Heading Inside Fence Should Not Split',
      ...repeatLines('inside', 5),
      '```',
      '## Folded Long Section',
      ...repeatLines('prose', 32),
      '<details><summary>More</summary>hidden</details>',
      '### Allowed Long Section',
      '<!-- wh:fold allow -->',
      ...repeatLines('prose', 32),
      '## Unfolded Long Section',
      ...repeatLines('prose', 35),
      '### Unfolded Code Section',
      '```ts',
      ...repeatLines('const y =', 20),
      '```',
    ].join('\n')

    const hits = findUnfoldedSections('docs/guide.md', doc)
    assert.deepEqual(hits, [
      {
        file: 'docs/guide.md',
        heading: '## Unfolded Long Section',
        lines: 36,
        reason: 'section',
        startLine: 79,
      },
      {
        file: 'docs/guide.md',
        heading: '### Unfolded Code Section',
        lines: 22,
        reason: 'code-block',
        startLine: 115,
      },
    ])

    // Custom limit overrides MAX_UNFOLDED_LINES
    const customHits = findUnfoldedSections(
      'docs/short.md',
      ['## Tiny', 'a', 'b', 'c'].join('\n'),
      3,
    )
    assert.equal(customHits.length, 1)
    assert.equal(customHits[0]?.lines, 4)
    assert.equal(customHits[0]?.reason, 'section')
  })

  it('trackedMarkdown splits git ls-files null-delimited output and handles undefined stdout', async () => {
    mockState.spawnImpl = async () => ({
      code: 0,
      stdout: undefined,
    })
    assert.deepEqual(await trackedMarkdown(), [])

    mockState.spawnImpl = async () => ({
      code: 0,
      stdout: 'README.md\0docs/one.md\0',
    })
    assert.deepEqual(await trackedMarkdown(), ['README.md', 'docs/one.md'])
  })

  it('main passes cleanly when all scanned files are folded, skipped, missing, mirrors, or unreadable', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    writeFileSync(
      path.join(tmpRoot, 'CHANGELOG.md'),
      makeLongSectionDoc('## v1.0.0', 40),
      'utf8',
    )
    mkdirSync(path.join(tmpRoot, 'template/base/universal'), {
      recursive: true,
    })
    writeFileSync(
      path.join(tmpRoot, 'template/base/universal/README.md'),
      makeLongSectionDoc('## Template', 40),
      'utf8',
    )
    mkdirSync(path.join(tmpRoot, 'node_modules/pkg'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'node_modules/pkg/README.md'),
      makeLongSectionDoc('## Vendor', 40),
      'utf8',
    )
    const mirrorPath = path.join(tmpRoot, 'mirror.md')
    writeFileSync(mirrorPath, makeLongSectionDoc('## Mirror', 40), 'utf8')
    mockState.readOnlyMirrors.add(mirrorPath)

    // Directory named dir.md triggers readFileSync catch -> continue
    mkdirSync(path.join(tmpRoot, 'dir.md'), { recursive: true })

    writeFileSync(path.join(tmpRoot, 'clean.md'), '## Short\nok\n', 'utf8')

    mockState.spawnImpl = async () => ({
      code: 0,
      stdout: [
        'CHANGELOG.md',
        'template/base/universal/README.md',
        'node_modules/pkg/README.md',
        'missing.md',
        'mirror.md',
        'dir.md',
        'clean.md',
      ].join('\0'),
    })

    process.exitCode = 0
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.debugCalls, [
      {
        args: [
          '[long-doc-sections-are-folded] every long section carries a fold.',
        ],
        ns: 'vowen:check',
      },
    ])
  })

  it('main emits warnings without failing when findings are below the tech-debt limit', async () => {
    writeFileSync(
      path.join(tmpRoot, 'code.md'),
      makeLongCodeBlockDoc('### Long Code', 22),
      'utf8',
    )
    writeFileSync(
      path.join(tmpRoot, 'section.md'),
      makeLongSectionDoc('## Long Prose', 35),
      'utf8',
    )
    mockState.spawnImpl = async () => ({
      code: 0,
      stdout: 'code.md\0section.md\0',
    })

    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 0)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /2 section\(s\) should carry a <details> fold \(1 past 30 lines, 1 with a fenced block past 20\):/,
    )
    assert.match(
      mockState.logs.find(l => l.level === 'warn')?.message ?? '',
      /2 finding\(s\), below the 25-finding tech-debt violation limit/,
    )
  })

  it('main sets process.exitCode = 1 and blocks when findings reach the tech-debt limit', async () => {
    const sections = Array.from({ length: 25 }, (_, i) =>
      makeLongSectionDoc(`## Section ${i + 1}`, 32),
    ).join('\n')
    writeFileSync(path.join(tmpRoot, 'many.md'), sections, 'utf8')
    mockState.spawnImpl = async () => ({
      code: 0,
      stdout: 'many.md\0',
    })

    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /25 section\(s\) must carry a <details> fold/,
    )
    assert.equal(
      mockState.logs.some(l => l.level === 'warn'),
      false,
    )
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = nodeSpawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /long-doc-sections-are-folded\.mts/)
  })
})

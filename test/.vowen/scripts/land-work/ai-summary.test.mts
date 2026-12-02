import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import type { CommitGroup } from '../../../../.vowen/scripts/land.mts'

interface AiSummaryMockState {
  discoverAiAgents: (options: {
    repoRoot?: string
  }) => Promise<Record<string, string>>
  gitSync: (
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => { status: number | null; stdout: string | Buffer | null | undefined }
  gitSyncCalls: Array<{
    args: readonly string[]
    options?: Record<string, unknown>
  }>
  localAssistEnabled: (cwd: string) => boolean
  resolveAiahBin: () => string | undefined
  runAiah: (
    task: string,
    input: string,
    config: { bin: string; cwd: string; timeoutMs: number },
  ) => Promise<
    | { outcome: 'ok'; value: unknown }
    | { outcome: 'skipped'; reason: string }
    | { outcome: 'failed'; reason: string }
  >
  runAiahCalls: Array<{
    task: string
    input: string
    config: { bin: string; cwd: string; timeoutMs: number }
  }>
  spawnAiAgent: (options: Record<string, unknown>) => Promise<{
    exitCode: number
    stdout: string
    unavailable?: boolean
    overloaded?: boolean
  }>
  spawnAiAgentCalls: Array<Record<string, unknown>>
}

const MOCK_KEY = Symbol.for('vowen.land-work.ai-summary.test.mocks')
const mockState: AiSummaryMockState = {
  discoverAiAgents: async () => ({}),
  gitSync: () => ({ status: 0, stdout: '' }),
  gitSyncCalls: [],
  localAssistEnabled: () => false,
  resolveAiahBin: () => undefined,
  runAiah: async () => ({ outcome: 'skipped', reason: 'mock' }),
  runAiahCalls: [],
  spawnAiAgent: async () => ({ exitCode: 0, stdout: '{}' }),
  spawnAiAgentCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const AI_DIR_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/')).href
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'land-work/ai-summary.mts'),
).href
const DISCOVER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/discover.mts'),
).href
const SPAWN_AI_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/spawn.mts')).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const AIAH_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/aiah.mts')).href
const MOCK_QUERY = '?ai-summary-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `${DISCOVER_URL}${MOCK_QUERY}`,
    `
const s = globalThis[Symbol.for('vowen.land-work.ai-summary.test.mocks')]
export async function discoverAiAgents(options) {
  return s.discoverAiAgents(options)
}
`,
  ],
  [
    `${SPAWN_AI_URL}${MOCK_QUERY}`,
    `
const s = globalThis[Symbol.for('vowen.land-work.ai-summary.test.mocks')]
export async function spawnAiAgent(options) {
  s.spawnAiAgentCalls.push(options)
  return s.spawnAiAgent(options)
}
`,
  ],
  [
    `${GIT_EXEC_URL}${MOCK_QUERY}`,
    `
const s = globalThis[Symbol.for('vowen.land-work.ai-summary.test.mocks')]
export function gitSync(args, options) {
  s.gitSyncCalls.push({ args, options })
  return s.gitSync(args, options)
}
`,
  ],
  [
    `${AIAH_URL}${MOCK_QUERY}`,
    `
const s = globalThis[Symbol.for('vowen.land-work.ai-summary.test.mocks')]
export function localAssistEnabled(cwd) {
  return s.localAssistEnabled(cwd)
}
export function resolveAiahBin() {
  return s.resolveAiahBin()
}
export async function runAiah(task, input, config) {
  s.runAiahCalls.push({ task, input, config })
  return s.runAiah(task, input, config)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('../ai/') && specifier.endsWith('.mjs')) {
      const target = `${specifier.slice('../ai/'.length, -'.mjs'.length)}.mts`
      const resolvedUrl = new URL(target, AI_DIR_URL).href
      if (context.parentURL === TARGET_URL) {
        const mockUrl = `${resolvedUrl}${MOCK_QUERY}`
        if (WRAPPERS.has(mockUrl)) {
          return { shortCircuit: true, url: mockUrl }
        }
      }
      return { shortCircuit: true, url: resolvedUrl }
    }
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPERS.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPERS.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const {
  aiahSubjects,
  aiahSummaries,
  parseSummaries,
  subjectDescription,
  summarizeGroups,
} = await import('../../../../.vowen/scripts/land-work/ai-summary.mts')

describe('ai-summary', () => {
  beforeEach(() => {
    mockState.discoverAiAgents = async () => ({})
    mockState.gitSync = () => ({ status: 0, stdout: '' })
    mockState.gitSyncCalls.length = 0
    mockState.localAssistEnabled = () => false
    mockState.resolveAiahBin = () => undefined
    mockState.runAiah = async () => ({ outcome: 'skipped', reason: 'mock' })
    mockState.runAiahCalls.length = 0
    mockState.spawnAiAgent = async () => ({ exitCode: 0, stdout: '{}' })
    mockState.spawnAiAgentCalls.length = 0
  })

  it('parseSummaries strips optional fences, filters keys/values, collapses whitespace, and handles invalid JSON', () => {
    assert.deepEqual(parseSummaries('not json', ['core']), new Map())
    assert.deepEqual(parseSummaries('["array"]', ['core']), new Map())
    assert.deepEqual(parseSummaries('null', ['core']), new Map())

    const longText = 'x'.repeat(450)
    const fenced = [
      '```json',
      JSON.stringify({
        core: '  Fix\n\tbug   in parser.  ',
        docs: longText,
        blank: '   \n\t  ',
        num: 42,
        unknown: 'ignored',
      }),
      '```',
    ].join('\n')

    const parsed = parseSummaries(fenced, ['core', 'docs', 'blank', 'num'])
    assert.equal(parsed.get('core'), 'Fix bug in parser.')
    assert.equal(parsed.get('docs'), 'x'.repeat(400))
    assert.equal(parsed.has('blank'), false)
    assert.equal(parsed.has('num'), false)
    assert.equal(parsed.has('unknown'), false)

    const bareFenced = '```\n{"core":"Bare fence"}\n```'
    assert.equal(parseSummaries(bareFenced, ['core']).get('core'), 'Bare fence')
  })

  it('subjectDescription extracts first line, strips conventional prefix, collapses whitespace, and caps length', () => {
    assert.equal(subjectDescription(''), '')
    assert.equal(
      subjectDescription('feat(core)!:   add   retry\r\nsecond line'),
      'add retry',
    )
    assert.equal(
      subjectDescription('fix:  handle  empty\nmore'),
      'handle empty',
    )
    assert.equal(subjectDescription('plain   description'), 'plain description')
    assert.equal(
      subjectDescription(`chore: ${'a'.repeat(100)}`),
      'a'.repeat(72),
    )
  })

  it('summarizeGroups respects LAND_WORK_NO_AI, single-file filter, and claude availability/failures', async () => {
    const multi: CommitGroup[] = [
      { paths: ['a.ts', 'b.ts'], scope: 'core', type: 'feat' },
      { paths: ['single.ts'], scope: 'single', type: 'chore' },
    ]

    const optedOut = await withEnv({ LAND_WORK_NO_AI: '1' }, () =>
      summarizeGroups('/tmp/repo', multi),
    )
    assert.equal(optedOut.size, 0)

    const onlySingle = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', [
        { paths: ['one.ts'], scope: 'single', type: 'chore' },
      ]),
    )
    assert.equal(onlySingle.size, 0)

    // Claude unavailable -> delegates to aiahSummaries (which returns empty when localAssist is disabled)
    const noClaude = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', multi),
    )
    assert.equal(noClaude.size, 0)

    // Claude available, spawn throws
    mockState.discoverAiAgents = async () => ({ claude: '/usr/bin/claude' })
    mockState.spawnAiAgent = async () => {
      throw new Error('spawn crashed')
    }
    const threw = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', multi),
    )
    assert.equal(threw.size, 0)

    // Non-zero exit / unavailable / overloaded
    for (const bad of [
      { exitCode: 1, stdout: '{"core":"x"}' },
      { exitCode: 0, stdout: '{"core":"x"}', unavailable: true },
      { exitCode: 0, stdout: '{"core":"x"}', overloaded: true },
    ]) {
      mockState.spawnAiAgent = async () => bad
      const res = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
        summarizeGroups('/tmp/repo', multi),
      )
      assert.equal(res.size, 0)
    }
  })

  it('summarizeGroups builds truncated diffs/prompts and returns parsed summaries on success', async () => {
    mockState.discoverAiAgents = async () => ({ claude: '/usr/bin/claude' })
    const bigDiff = 'd'.repeat(6500)
    // 8 multi-file groups each with a 6000-char truncated diff exceeds MAX_PROMPT_CHARS (40_000)
    const manyGroups: CommitGroup[] = Array.from({ length: 8 }, (_, idx) => ({
      paths: [`g${idx}/a.ts`, `g${idx}/b.ts`],
      scope: `s${idx}`,
      type: 'feat',
    }))
    mockState.gitSync = args => {
      if (args.includes('g0/a.ts')) {
        return { status: 0, stdout: undefined }
      }
      return { status: 0, stdout: bigDiff }
    }
    mockState.spawnAiAgent = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ s0: 'Renamed files.', s1: 'Updated logic.' }),
    })

    const res = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', manyGroups),
    )
    assert.equal(res.get('s0'), 'Renamed files.')
    assert.equal(res.get('s1'), 'Updated logic.')
    assert.equal(mockState.spawnAiAgentCalls.length, 1)
    const prompt = String(mockState.spawnAiAgentCalls[0]?.prompt ?? '')
    assert.match(prompt, /\(no tracked-file diff — new or renamed files\)/)
    assert.match(prompt, /… \(truncated\)/)
    assert.ok(prompt.length < 41_500)
  })

  it('summarizeGroups routes directly to Claude Haiku first, picks a single fallback CLI when Claude is absent, and falls back to local aiah when no cloud CLI succeeds', async () => {
    const groups: CommitGroup[] = [
      { paths: ['a/1.ts', 'a/2.ts'], scope: 'a', type: 'feat' },
      { paths: ['b/1.ts', 'b/2.ts'], scope: 'b', type: 'fix' },
    ]
    mockState.gitSync = () => ({ status: 0, stdout: 'diff --git' })

    // 1. Latency-first: direct single-shot Claude Haiku even when localAssist is enabled -> 0 local Chrome spawns.
    mockState.localAssistEnabled = () => true
    mockState.resolveAiahBin = () => '/usr/local/bin/aiah'
    mockState.discoverAiAgents = async () => ({
      claude: '/usr/bin/claude',
      codex: '/usr/bin/codex',
      opencode: '/usr/bin/opencode',
    })
    mockState.spawnAiAgent = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ a: 'Haiku summary a.', b: 'Haiku summary b.' }),
    })
    const directClaude = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', groups),
    )
    assert.equal(directClaude.get('a'), 'Haiku summary a.')
    assert.equal(directClaude.get('b'), 'Haiku summary b.')
    assert.equal(mockState.runAiahCalls.length, 0)
    assert.equal(mockState.spawnAiAgentCalls.length, 1)
    assert.equal(mockState.spawnAiAgentCalls[0]?.['agent'], 'claude')
    assert.equal(mockState.spawnAiAgentCalls[0]?.['model'], 'claude-haiku-4-5')
    assert.equal(mockState.spawnAiAgentCalls[0]?.['effort'], 'low')

    // 2. Claude-less machine (including explicit `claude: undefined` key): single fallback CLI (codex when available, else opencode).
    mockState.spawnAiAgentCalls.length = 0
    mockState.discoverAiAgents = async () => ({
      claude: undefined,
      codex: '/usr/bin/codex',
      opencode: '/usr/bin/opencode',
    })
    mockState.spawnAiAgent = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ a: 'Codex summary.', b: 'Codex summary b.' }),
    })
    const codexOnly = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', groups),
    )
    assert.equal(codexOnly.get('a'), 'Codex summary.')
    assert.equal(mockState.spawnAiAgentCalls.length, 1)
    assert.equal(mockState.spawnAiAgentCalls[0]?.['agent'], 'codex')
    assert.equal(mockState.spawnAiAgentCalls[0]?.['model'], 'gpt-6-luna')

    mockState.spawnAiAgentCalls.length = 0
    mockState.discoverAiAgents = async () => ({
      opencode: '/usr/bin/opencode',
    })
    mockState.spawnAiAgent = async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ a: 'Opencode summary.' }),
    })
    const opencodeOnly = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', groups),
    )
    assert.equal(opencodeOnly.get('a'), 'Opencode summary.')
    assert.equal(mockState.spawnAiAgentCalls.length, 1)
    assert.equal(mockState.spawnAiAgentCalls[0]?.['agent'], 'opencode')
    assert.equal(
      mockState.spawnAiAgentCalls[0]?.['model'],
      'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    )

    // 3. Keyless fallback: when no cloud CLI resolves, falls back to local aiahSummaries.
    mockState.spawnAiAgentCalls.length = 0
    mockState.runAiahCalls.length = 0
    mockState.discoverAiAgents = async () => ({})
    mockState.runAiah = async () => ({
      outcome: 'ok',
      value: { summary: 'Local summary.' },
    })
    const localFallback = await withEnv({ LAND_WORK_NO_AI: undefined }, () =>
      summarizeGroups('/tmp/repo', groups),
    )
    assert.equal(localFallback.get('a'), 'Local summary.')
    assert.equal(localFallback.get('b'), 'Local summary.')
    assert.equal(mockState.spawnAiAgentCalls.length, 0)
    assert.equal(mockState.runAiahCalls.length, 2)
  })

  it('aiahSummaries handles opt-out, missing bin, empty diffs, non-ok outcomes, budget, and valid summaries', async t => {
    const groups: CommitGroup[] = [
      { paths: ['a/1.ts', 'a/2.ts'], scope: 'a', type: 'feat' },
      { paths: ['b/1.ts', 'b/2.ts'], scope: 'b', type: 'feat' },
      { paths: ['c/1.ts', 'c/2.ts'], scope: 'c', type: 'feat' },
      { paths: ['d/1.ts', 'd/2.ts'], scope: 'd', type: 'feat' },
    ]

    assert.equal((await aiahSummaries('/tmp/repo', groups)).size, 0)

    mockState.localAssistEnabled = () => true
    assert.equal((await aiahSummaries('/tmp/repo', groups)).size, 0)

    mockState.resolveAiahBin = () => '/usr/local/bin/aiah'
    mockState.gitSync = args => {
      if (args.includes('a/1.ts')) {
        return { status: 0, stdout: '' }
      }
      return { status: 0, stdout: 'diff --git' }
    }
    mockState.runAiah = async (_task, _input, _cfg) => {
      const idx = mockState.runAiahCalls.length
      if (idx === 1) {
        return { outcome: 'ok', value: { summary: '  Summary\n  for b.  ' } }
      }
      if (idx === 2) {
        return { outcome: 'ok', value: { summary: '   ' } }
      }
      return { outcome: 'failed', reason: 'model error' }
    }

    const partial = await aiahSummaries('/tmp/repo', groups)
    assert.deepEqual([...partial.entries()], [['b', 'Summary for b.']])
    assert.equal(mockState.runAiahCalls.length, 3)

    // Total budget exhaustion stops loop before processing remaining groups
    mockState.runAiahCalls.length = 0
    let nowCall = 0
    t.mock.method(Date, 'now', () => {
      nowCall += 1
      return nowCall === 1 ? 1000 : 100_000
    })
    const budgeted = await aiahSummaries('/tmp/repo', groups)
    assert.equal(budgeted.size, 0)
    assert.equal(mockState.runAiahCalls.length, 0)
  })

  it('aiahSubjects handles opt-out, empty groups, missing bin, empty diffs, non-ok outcomes, budget, and single-file groups', async t => {
    const groups: CommitGroup[] = [
      { paths: ['empty.ts'], scope: 'empty', type: 'chore' },
      { paths: ['one.ts'], scope: 'one', type: 'feat' },
      { paths: ['two/a.ts', 'two/b.ts'], scope: 'two', type: 'fix' },
      { paths: ['three.ts'], scope: 'three', type: 'chore' },
    ]

    assert.equal((await aiahSubjects('/tmp/repo', groups)).size, 0)

    mockState.localAssistEnabled = () => true
    assert.equal((await aiahSubjects('/tmp/repo', [])).size, 0)
    assert.equal((await aiahSubjects('/tmp/repo', groups)).size, 0)

    mockState.resolveAiahBin = () => '/usr/local/bin/aiah'
    mockState.gitSync = args => {
      if (args.includes('empty.ts')) {
        return { status: 0, stdout: '' }
      }
      return { status: 0, stdout: 'diff --git' }
    }
    mockState.runAiah = async () => {
      const idx = mockState.runAiahCalls.length
      if (idx === 1) {
        return { outcome: 'ok', value: { subject: 'feat(one):  add single  ' } }
      }
      if (idx === 2) {
        return { outcome: 'ok', value: { subject: 'fix:   ' } }
      }
      return { outcome: 'skipped', reason: 'no backend' }
    }

    const res = await aiahSubjects('/tmp/repo', groups)
    assert.deepEqual([...res.entries()], [['one', 'add single']])
    assert.equal(mockState.runAiahCalls.length, 3)

    // Budget exhaustion
    mockState.runAiahCalls.length = 0
    let nowCall = 0
    t.mock.method(Date, 'now', () => {
      nowCall += 1
      return nowCall === 1 ? 5000 : 200_000
    })
    const budgeted = await aiahSubjects('/tmp/repo', groups)
    assert.equal(budgeted.size, 0)
    assert.equal(mockState.runAiahCalls.length, 0)
  })
})

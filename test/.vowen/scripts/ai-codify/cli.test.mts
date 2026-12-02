import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface CliMockState {
  discoverAiAgents: (options?: {
    repoRoot?: string
  }) => Promise<Record<string, string>>
  isMainModuleResult: boolean
  logs: LogEntry[]
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
  spawn: (
    command: string,
    args?: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<{ code: number | null }>
  spawnAiAgent: (options: Record<string, unknown>) => Promise<{
    attempts: number
    durationMs: number
    exitCode: number
    stderr: string
  }>
  spawnAiAgentCalls: Array<Record<string, unknown>>
  spawnCalls: SpawnCall[]
}

const MOCK_KEY = Symbol.for('vowen.ai-codify.cli.test.mocks')
const mockState: CliMockState = {
  discoverAiAgents: async () => ({}),
  isMainModuleResult: true,
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  spawn: async () => ({ code: 0 }),
  spawnAiAgent: async () => ({
    attempts: 1,
    durationMs: 2500,
    exitCode: 0,
    stderr: '',
  }),
  spawnAiAgentCalls: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const AI_DIR_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/')).href
const TARGET_PATH = path.join(SCRIPTS_DIR, 'ai-codify/cli.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DISCOVER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/discover.mts'),
).href
const SPAWN_AI_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/spawn.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?ai-codify-cli-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `
export { scriptStdio } from ${JSON.stringify(SCRIPT_OUTPUT_URL)}
const state = globalThis[Symbol.for('vowen.ai-codify.cli.test.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function getScriptLogger() {
  return {
    info(message) { state.logs.push({ level: 'info', message }) },
    log(message) { state.logs.push({ level: 'log', message }) },
    warn(message) { state.logs.push({ level: 'warn', message }) },
    error(message) { state.logs.push({ level: 'error', message }) },
    fail(message) { state.logs.push({ level: 'fail', message }) },
  }
}
`,
  ],
  [
    `${DISCOVER_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai-codify.cli.test.mocks')]
export async function discoverAiAgents(options) {
  return state.discoverAiAgents(options)
}
`,
  ],
  [
    `${SPAWN_AI_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai-codify.cli.test.mocks')]
export async function spawnAiAgent(options) {
  state.spawnAiAgentCalls.push(options)
  return state.spawnAiAgent(options)
}
`,
  ],
  [
    `${CHILD_PROCESS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai-codify.cli.test.mocks')]
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return state.spawn(command, args, options)
}
`,
  ],
  [
    `${IS_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai-codify.cli.test.mocks')]
export function isMainModule() {
  return state.isMainModuleResult
}
`,
  ],
  [
    `${RUN_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai-codify.cli.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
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
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { AI_PROFILE } =
  await import('../../../../.vowen/scripts/ai/profiles.mts')
const { REPO_ROOT } = await import('../../../../.vowen/scripts/paths.mts')
const {
  buildCodifyPrompt,
  delegateToCodifyRule,
  hasClaudeCli,
  main,
  parseArgs,
} = await import('../../../../.vowen/scripts/ai-codify/cli.mts')

describe('ai-codify cli', () => {
  const initialExitCode = process.exitCode

  beforeEach(() => {
    process.exitCode = undefined
    mockState.discoverAiAgents = async () => ({})
    mockState.logs = []
    mockState.scriptArgs = []
    mockState.spawn = async () => ({ code: 0 })
    mockState.spawnAiAgent = async () => ({
      attempts: 1,
      durationMs: 2500,
      exitCode: 0,
      stderr: '',
    })
    mockState.spawnAiAgentCalls = []
    mockState.spawnCalls = []
  })

  afterEach(() => {
    process.exitCode = initialExitCode
  })

  it('registers entrypoint with runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    const meta = entry.meta as { describe: string; help: string; json: string }
    assert.match(meta.describe, /author one codification surface/)
    assert.match(meta.help, /--surface <surface>/)
    assert.equal(meta.json, 'result')

    mockState.scriptArgs = [
      '--surface',
      'check',
      '--discipline',
      'Enforce rule',
      '--no-ai',
    ]
    await (entry.fn as () => Promise<void>)()
    assert.equal(mockState.logs.length, 0)
  })

  it('parseArgs parses all supported flags and validates required and enum inputs', () => {
    assert.deepEqual(
      parseArgs([
        '--unknown-flag',
        '--surface',
        'hook-guard',
        '--discipline',
        'Block bad bash commands',
        '--incident',
        'Agent ran destructive command',
        '--memory',
        '/tmp/memory.md',
        '--name',
        'bad-bash-guard',
        '--apply',
        '--no-ai',
      ]),
      {
        apply: true,
        discipline: 'Block bad bash commands',
        incident: 'Agent ran destructive command',
        memory: '/tmp/memory.md',
        name: 'bad-bash-guard',
        noAi: true,
        surface: 'hook-guard',
      },
    )

    assert.deepEqual(
      parseArgs(['--surface', 'check', '--discipline', 'Keep paths clean']),
      {
        apply: false,
        discipline: 'Keep paths clean',
        incident: '',
        memory: undefined,
        name: undefined,
        noAi: false,
        surface: 'check',
      },
    )

    assert.throws(() => parseArgs([]), /--surface is required/)
    assert.throws(
      () => parseArgs(['--surface', 'not-a-surface', '--discipline', 'Rule']),
      /--surface must be one of/,
    )
    assert.throws(() => parseArgs(['--surface']), /--surface must be one of/)
    assert.throws(
      () => parseArgs(['--surface', 'check']),
      /--discipline is required/,
    )
    assert.throws(
      () => parseArgs(['--surface', 'check', '--discipline', '   ']),
      /--discipline is required/,
    )
    assert.throws(
      () => parseArgs(['--surface', 'check', '--discipline']),
      /--discipline is required/,
    )
  })

  it('buildCodifyPrompt includes optional incident, name, and readable memory content', t => {
    const tmpdir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-ai-codify-prompt-'),
    )
    t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

    const memFile = path.join(tmpdir, 'lesson.md')
    writeFileSync(memFile, 'Always check the lockfile.\n')
    const emptyMemFile = path.join(tmpdir, 'empty.md')
    writeFileSync(emptyMemFile, '')
    const unreadableDir = path.join(tmpdir, 'dir-as-file')
    mkdirSync(unreadableDir)

    const fullPrompt = buildCodifyPrompt({
      apply: false,
      discipline: 'Verify lockfile in check',
      incident: 'Lockfile drifted',
      memory: memFile,
      name: 'lockfile-check',
      noAi: false,
      surface: 'check',
    })
    assert.match(
      fullPrompt,
      /<discipline>Verify lockfile in check<\/discipline>/,
    )
    assert.match(
      fullPrompt,
      /<motivating-incident>Lockfile drifted<\/motivating-incident>/,
    )
    assert.match(fullPrompt, /<suggested-name>lockfile-check<\/suggested-name>/)
    assert.match(fullPrompt, /<memory description=/)
    assert.match(fullPrompt, /Always check the lockfile\./)
    assert.match(fullPrompt, /<surface name="check">/)
    assert.match(fullPrompt, /<verify-before-stop>/)

    const minimalPrompt = buildCodifyPrompt({
      apply: false,
      discipline: 'Minimal rule',
      incident: '   ',
      memory: path.join(tmpdir, 'missing.md'),
      name: undefined,
      noAi: false,
      surface: 'lint-rule',
    })
    assert.doesNotMatch(minimalPrompt, /<motivating-incident>/)
    assert.doesNotMatch(minimalPrompt, /<suggested-name>/)
    assert.doesNotMatch(minimalPrompt, /<memory/)

    const emptyMemPrompt = buildCodifyPrompt({
      apply: false,
      discipline: 'Empty memory',
      incident: '',
      memory: emptyMemFile,
      name: undefined,
      noAi: false,
      surface: 'hook-nudge',
    })
    assert.doesNotMatch(emptyMemPrompt, /<memory/)

    const dirMemPrompt = buildCodifyPrompt({
      apply: false,
      discipline: 'Unreadable memory',
      incident: '',
      memory: unreadableDir,
      name: undefined,
      noAi: false,
      surface: 'hook-guard',
    })
    assert.doesNotMatch(dirMemPrompt, /<memory/)
  })

  it('delegateToCodifyRule skips without memory and forwards flags when memory is present', async () => {
    const missing = await delegateToCodifyRule({
      apply: false,
      discipline: 'Doc rule',
      incident: '',
      memory: undefined,
      name: undefined,
      noAi: false,
      surface: 'agents-doc',
    })
    assert.deepEqual(missing, { exitCode: 1 })
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'warn')
    assert.match(mockState.logs[0]!.message, /requires --memory/)
    assert.equal(mockState.spawnCalls.length, 0)

    mockState.spawn = async () => ({ code: 0 })
    const dryDelegated = await delegateToCodifyRule({
      apply: false,
      discipline: 'Doc rule',
      incident: '',
      memory: '/tmp/rule.md',
      name: undefined,
      noAi: false,
      surface: 'agents-doc',
    })
    assert.deepEqual(dryDelegated, { exitCode: 0 })
    assert.equal(mockState.spawnCalls.length, 1)
    assert.deepEqual(mockState.spawnCalls[0]!.args, [
      '.vowen/scripts/codify-rule.mts',
      '--memory',
      '/tmp/rule.md',
    ])
    assert.equal(mockState.spawnCalls[0]!.command, process.execPath)
    assert.equal(mockState.spawnCalls[0]!.options.cwd, REPO_ROOT)

    mockState.spawn = async () => ({ code: null })
    const applyDelegated = await delegateToCodifyRule({
      apply: true,
      discipline: 'Doc rule',
      incident: '',
      memory: '/tmp/rule.md',
      name: undefined,
      noAi: false,
      surface: 'agents-doc',
    })
    assert.deepEqual(applyDelegated, { exitCode: 1 })
    assert.deepEqual(mockState.spawnCalls[1]!.args, [
      '.vowen/scripts/codify-rule.mts',
      '--memory',
      '/tmp/rule.md',
      '--apply',
    ])
  })

  it('hasClaudeCli checks whether claude is present in discovered agents', async () => {
    mockState.discoverAiAgents = async () => ({ codex: '/usr/bin/codex' })
    assert.equal(await hasClaudeCli(REPO_ROOT), false)

    mockState.discoverAiAgents = async () => ({ claude: '/usr/bin/claude' })
    assert.equal(await hasClaudeCli(REPO_ROOT), true)
  })

  it('main honors --no-ai and SKIP_AI_CODIFY=1', async () => {
    mockState.scriptArgs = [
      '--surface',
      'check',
      '--discipline',
      'Rule',
      '--no-ai',
    ]
    await main()
    assert.equal(mockState.logs.length, 0)
    assert.equal(mockState.spawnAiAgentCalls.length, 0)

    mockState.scriptArgs = ['--surface', 'check', '--discipline', 'Rule']
    await withEnv({ SKIP_AI_CODIFY: '1' }, async () => {
      await main()
    })
    assert.equal(mockState.logs.length, 0)
    assert.equal(mockState.spawnAiAgentCalls.length, 0)
  })

  it('main routes agents-doc to delegateToCodifyRule and propagates non-zero exitCode', async () => {
    mockState.scriptArgs = [
      '--surface',
      'agents-doc',
      '--discipline',
      'Document rule',
      '--memory',
      '/tmp/mem.md',
    ]
    mockState.spawn = async () => ({ code: 0 })
    await withEnv({ SKIP_AI_CODIFY: undefined }, async () => {
      await main()
    })
    assert.equal(process.exitCode, undefined)

    mockState.scriptArgs = [
      '--surface',
      'agents-doc',
      '--discipline',
      'Document rule',
    ]
    await withEnv({ SKIP_AI_CODIFY: undefined }, async () => {
      await main()
    })
    assert.equal(process.exitCode, 1)
  })

  it('main performs dry run by default without spawning AI agent', async () => {
    mockState.scriptArgs = [
      '--surface',
      'check',
      '--discipline',
      'Require pure scan helper',
    ]
    await withEnv({ SKIP_AI_CODIFY: undefined }, async () => {
      await main()
    })
    assert.equal(mockState.spawnAiAgentCalls.length, 0)
    assert.equal(mockState.logs.length, 3)
    assert.match(
      mockState.logs[0]!.message,
      /ai-codify DRY RUN — surface=check tier=sonnet/,
    )
    assert.match(mockState.logs[1]!.message, /Prompt that WOULD be sent/)
    assert.match(
      mockState.logs[2]!.message,
      /<discipline>Require pure scan helper<\/discipline>/,
    )
  })

  it('main skips --apply when claude CLI is missing on PATH', async () => {
    mockState.scriptArgs = [
      '--surface',
      'hook-guard',
      '--discipline',
      'Guard edits',
      '--apply',
    ]
    mockState.discoverAiAgents = async () => ({})
    await withEnv({ SKIP_AI_CODIFY: undefined }, async () => {
      await main()
    })
    assert.equal(mockState.spawnAiAgentCalls.length, 0)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'warn')
    assert.match(
      mockState.logs[0]!.message,
      /Skipping ai-codify \(claude CLI not on PATH\)\. Surface hook-guard was not authored\./,
    )
  })

  it('main handles --apply failure and success with tier-matched AI_PROFILE.full options', async () => {
    mockState.discoverAiAgents = async () => ({ claude: '/mock/claude' })
    mockState.scriptArgs = [
      '--surface',
      'lint-rule',
      '--discipline',
      'Forbid stale pattern',
      '--apply',
    ]

    mockState.spawnAiAgent = async () => ({
      attempts: 2,
      durationMs: 4200,
      exitCode: 3,
      stderr: 'agent errored out',
    })
    await withEnv({ SKIP_AI_CODIFY: undefined }, async () => {
      await main()
    })
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.spawnAiAgentCalls.length, 1)
    assert.equal(mockState.spawnAiAgentCalls[0]!.cwd, REPO_ROOT)
    assert.equal(mockState.spawnAiAgentCalls[0]!.effort, 'high')
    assert.equal(
      mockState.spawnAiAgentCalls[0]!.permissionMode,
      AI_PROFILE.full.permissionMode,
    )
    assert.deepEqual(
      mockState.spawnAiAgentCalls[0]!.tools,
      AI_PROFILE.full.tools,
    )
    assert.deepEqual(
      mockState.spawnAiAgentCalls[0]!.disallow,
      AI_PROFILE.full.disallow,
    )
    assert.equal(mockState.logs[1]!.level, 'warn')
    assert.match(
      mockState.logs[1]!.message,
      /ai-codify agent exited 3 for surface lint-rule: agent errored out/,
    )

    process.exitCode = undefined
    mockState.logs = []
    mockState.spawnAiAgent = async () => ({
      attempts: 1,
      durationMs: 3000,
      exitCode: 0,
      stderr: '',
    })
    await withEnv({ SKIP_AI_CODIFY: undefined }, async () => {
      await main()
    })
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.logs.length, 2)
    assert.match(
      mockState.logs[0]!.message,
      /ai-codify authoring lint-rule \(opus\/high\)/,
    )
    assert.match(
      mockState.logs[1]!.message,
      /ai-codify authored lint-rule in 3s \(1 attempt\(s\)\)/,
    )
  })

  it('runs as a real CLI child process with registerHooks preload for --help and dry-run', t => {
    const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-codify-e2e-'))
    t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

    const discoverMock = path.join(tmpdir, 'discover-mock.mjs')
    const spawnAiMock = path.join(tmpdir, 'spawn-ai-mock.mjs')
    const preload = path.join(tmpdir, 'preload.mjs')

    writeFileSync(
      discoverMock,
      `export async function discoverAiAgents() { return {} }\n`,
    )
    writeFileSync(
      spawnAiMock,
      `export async function spawnAiAgent() { return { attempts: 1, durationMs: 0, exitCode: 0, stderr: '' } }\n`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
const aiDirUrl = ${JSON.stringify(AI_DIR_URL)}
const discoverUrl = ${JSON.stringify(pathToFileURL(discoverMock).href)}
const spawnAiUrl = ${JSON.stringify(pathToFileURL(spawnAiMock).href)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (specifier.startsWith('../ai/') && specifier.endsWith('.mjs')) {
      const target = specifier.slice('../ai/'.length, -'.mjs'.length) + '.mts'
      if (target === 'discover.mts') {
        return { shortCircuit: true, url: discoverUrl }
      }
      if (target === 'spawn.mts') {
        return { shortCircuit: true, url: spawnAiUrl }
      }
      return { shortCircuit: true, url: new URL(target, aiDirUrl).href }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const helpRes = nodeSpawnSync(
      process.execPath,
      ['--import', preload, TARGET_PATH, '--help'],
      { encoding: 'utf8' },
    )
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(
      helpRes.stdout,
      /Usage: node \.vowen\/scripts\/ai-codify\/cli\.mts/,
    )

    const dryRes = nodeSpawnSync(
      process.execPath,
      [
        '--import',
        preload,
        TARGET_PATH,
        '--surface',
        'check',
        '--discipline',
        'Enforce CLI test',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(dryRes.status, 0, dryRes.stderr)
    assert.match(dryRes.stdout, /ai-codify DRY RUN — surface=check/)
  })
})

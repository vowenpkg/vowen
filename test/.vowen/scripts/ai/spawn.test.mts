import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  AiAgentName,
  DiscoveredAgents,
  SpawnAiAgentOptions,
} from '../../../../.vowen/scripts/ai/types.mts'

interface MockChildResult {
  code: number | null
  stderr: string
  stdout: string
}

interface SpawnMockState {
  discoverAiAgents?: (() => Promise<DiscoveredAgents>) | undefined
  spawnCalls: Array<{
    args: string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnImpl?:
    | ((
        command: string,
        args: string[],
        options: Record<string, unknown>,
      ) => Promise<MockChildResult> & {
        process: { stdin?: { end: (chunk: string) => void } | undefined }
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.spawn.test.mocks')
const mockState: SpawnMockState = { spawnCalls: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'ai/spawn.mts')).href
const DISCOVER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/discover.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?spawn-mock=1'

const DISCOVER_WRAPPER = `
const state = globalThis[Symbol.for('vowen.ai.spawn.test.mocks')]
export async function discoverAiAgents(options) {
  if (!state.discoverAiAgents) {
    return {}
  }
  return await state.discoverAiAgents(options)
}
`

const CHILD_PROCESS_WRAPPER = `
const state = globalThis[Symbol.for('vowen.ai.spawn.test.mocks')]
export function spawn(command, args, options) {
  state.spawnCalls.push({ command, args, options })
  return state.spawnImpl(command, args, options)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === DISCOVER_URL || resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${DISCOVER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: DISCOVER_WRAPPER,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_PROCESS_WRAPPER,
      }
    }
    return nextLoad(url, context)
  },
})

const { buildArgs, isAdaptiveOnlyModel, spawnAiAgent } =
  await import('../../../../.vowen/scripts/ai/spawn.mts')

function baseOptions(
  overrides: Partial<SpawnAiAgentOptions> = {},
): SpawnAiAgentOptions {
  return {
    cwd: '/repo/work',
    disallow: [],
    permissionMode: 'plan',
    prompt: 'inspect code',
    tools: [],
    ...overrides,
  }
}

describe('spawn', () => {
  beforeEach(() => {
    mockState.discoverAiAgents = undefined
    mockState.spawnImpl = undefined
    mockState.spawnCalls = []
  })

  it('detects adaptive-only models across word-boundary and claude-prefixed names', () => {
    assert.equal(isAdaptiveOnlyModel('claude-fable-5'), true)
    assert.equal(isAdaptiveOnlyModel('MYTHOS'), true)
    assert.equal(isAdaptiveOnlyModel('claude-fable5'), true)
    assert.equal(isAdaptiveOnlyModel('claude-mythos2'), true)
    assert.equal(isAdaptiveOnlyModel('claude-opus-4-8'), false)
    assert.equal(isAdaptiveOnlyModel(''), false)
  })

  it('builds agent-specific CLI args for claude, codex, gemini, and opencode', () => {
    assert.deepEqual(
      buildArgs(
        'claude',
        baseOptions({
          addDirs: ['/extra/a', '/extra/b'],
          allow: ['Bash(git status)'],
          disallow: ['Write', 'Edit'],
          effort: 'high',
          extraArgs: ['--verbose'],
          model: 'claude-opus-4-8',
          permissionMode: 'acceptEdits',
          tools: ['Read'],
        }),
      ),
      [
        '--print',
        '--permission-mode',
        'acceptEdits',
        '--add-dir',
        '/repo/work',
        '--add-dir',
        '/extra/a',
        '--add-dir',
        '/extra/b',
        '--model',
        'claude-opus-4-8',
        '--effort',
        'high',
        '--allowedTools',
        'Read',
        'Bash(git status)',
        '--disallowedTools',
        'Write',
        'Edit',
        '--verbose',
      ],
    )

    // Claude omits --effort for adaptive-only models and includes --effort when model is omitted.
    assert.deepEqual(
      buildArgs(
        'claude',
        baseOptions({
          effort: 'xhigh',
          model: 'claude-fable-5',
          permissionMode: 'plan',
        }),
      ),
      [
        '--print',
        '--permission-mode',
        'plan',
        '--add-dir',
        '/repo/work',
        '--model',
        'claude-fable-5',
      ],
    )
    assert.deepEqual(buildArgs('claude', baseOptions({ effort: 'low' })), [
      '--print',
      '--permission-mode',
      'plan',
      '--add-dir',
      '/repo/work',
      '--effort',
      'low',
    ])

    // Codex puts --sandbox/--ask-for-approval BEFORE exec, maps max -> xhigh, adds --ephemeral, and reads stdin via '-'.
    assert.deepEqual(
      buildArgs(
        'codex',
        baseOptions({
          disallow: ['Bash'],
          effort: 'max',
          extraArgs: ['--json'],
          model: 'gpt-6-luna',
          permissionMode: 'plan',
          tools: ['Read', 'Grep'],
        }),
      ),
      [
        '--sandbox',
        'read-only',
        '--ask-for-approval',
        'never',
        'exec',
        '--model',
        'gpt-6-luna',
        '-c',
        'model_reasoning_effort=xhigh',
        '--ephemeral',
        '--json',
        '-',
      ],
    )
    assert.deepEqual(
      buildArgs(
        'codex',
        baseOptions({
          effort: 'medium',
          permissionMode: 'dontAsk',
        }),
      ),
      [
        '--sandbox',
        'workspace-write',
        '--ask-for-approval',
        'never',
        'exec',
        '-c',
        'model_reasoning_effort=medium',
        '--ephemeral',
        '-',
      ],
    )

    // Gemini uses --no-interactive, --workspace, --allowed-tools, --denied-tools, and --read-only for plan.
    assert.deepEqual(
      buildArgs(
        'gemini',
        baseOptions({
          disallow: ['Shell'],
          effort: 'high',
          permissionMode: 'plan',
          tools: ['Read'],
        }),
      ),
      [
        '--no-interactive',
        '--workspace',
        '/repo/work',
        '--allowed-tools',
        'Read',
        '--denied-tools',
        'Shell',
        '--read-only',
      ],
    )

    // OpenCode uses `run`, optional `--model`, and optional extraArgs (prompt piped to stdin).
    assert.deepEqual(
      buildArgs(
        'opencode' as AiAgentName,
        baseOptions({
          disallow: ['Edit'],
          extraArgs: ['--format', 'json'],
          model:
            'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
          permissionMode: 'plan',
          tools: ['Read', 'Glob'],
        }),
      ),
      [
        'run',
        '--model',
        'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
        '--format',
        'json',
      ],
    )
    assert.deepEqual(buildArgs('opencode' as AiAgentName, baseOptions()), [
      'run',
    ])
  })

  it('throws when the chosen agent binary is not discovered', async () => {
    mockState.discoverAiAgents = async () => ({})
    await assert.rejects(
      () => spawnAiAgent(baseOptions()),
      /AI agent CLI not found: claude/,
    )

    mockState.discoverAiAgents = async () => ({ claude: '/bin/claude' })
    await assert.rejects(
      () => spawnAiAgent(baseOptions({ agent: 'gemini' })),
      /AI agent CLI not found: gemini/,
    )
  })

  it('spawns the discovered agent, writes prompt to stdin, and classifies stdout/stderr', async () => {
    const writtenPrompts: string[] = []
    mockState.discoverAiAgents = async () => ({
      codex: '/usr/bin/codex',
      gemini: '/usr/bin/gemini',
    })
    mockState.spawnImpl = () => {
      const promise = Promise.resolve({
        code: 0,
        stderr: '',
        stdout: 'all good',
      }) as Promise<MockChildResult> & {
        process: { stdin?: { end: (chunk: string) => void } }
      }
      promise.process = {
        stdin: {
          end(chunk: string) {
            writtenPrompts.push(chunk)
          },
        },
      }
      return promise
    }

    const okResult = await spawnAiAgent(
      baseOptions({ prompt: 'check diff', timeoutMs: 5000 }),
    )
    assert.equal(mockState.spawnCalls.length, 1)
    assert.equal(mockState.spawnCalls[0]?.command, '/usr/bin/codex')
    assert.deepEqual(mockState.spawnCalls[0]?.options, {
      cwd: '/repo/work',
      stdio: 'pipe',
      throws: false,
      timeout: 5000,
    })
    assert.deepEqual(writtenPrompts, ['check diff'])
    assert.equal(okResult.attempts, 1)
    assert.equal(okResult.exitCode, 0)
    assert.equal(okResult.stdout, 'all good')
    assert.equal(okResult.stderr, '')
    assert.equal(okResult.overloaded, false)
    assert.equal(okResult.unavailable, false)
    assert.ok(okResult.durationMs >= 0)

    // Forwards explicit env overrides merged over process.env when provided.
    await spawnAiAgent(
      baseOptions({ env: { CODEX_COMPANION_SESSION_ID: '' }, prompt: 'env' }),
    )
    assert.equal(
      (
        mockState.spawnCalls[1]?.options.env as
          | Record<string, string>
          | undefined
      )?.CODEX_COMPANION_SESSION_ID,
      '',
    )

    // Null exit code defaults to 1, missing stdin is tolerated, and overloaded/unavailable stderr flags are detected.
    mockState.spawnImpl = () => {
      const promise = Promise.resolve({
        code: null,
        stderr: 'HTTP 529 Overloaded: issue with the selected model',
        stdout: '',
      }) as Promise<MockChildResult> & {
        process: { stdin?: { end: (chunk: string) => void } | undefined }
      }
      promise.process = {}
      return promise
    }
    const flagged = await spawnAiAgent(baseOptions({ agent: 'gemini' }))
    assert.equal(flagged.exitCode, 1)
    assert.equal(flagged.overloaded, true)
    assert.equal(flagged.unavailable, true)
  })

  it('catches spawn rejections for Error and non-Error values', async () => {
    mockState.discoverAiAgents = async () => ({ claude: '/bin/claude' })

    mockState.spawnImpl = () => {
      const promise = Promise.reject(
        new Error('ENOENT'),
      ) as Promise<MockChildResult> & {
        process: { stdin?: { end: (chunk: string) => void } }
      }
      promise.process = {}
      return promise
    }
    const errResult = await spawnAiAgent(baseOptions())
    assert.deepEqual(
      {
        attempts: errResult.attempts,
        exitCode: errResult.exitCode,
        overloaded: errResult.overloaded,
        stderr: errResult.stderr,
        stdout: errResult.stdout,
        unavailable: errResult.unavailable,
      },
      {
        attempts: 1,
        exitCode: 1,
        overloaded: false,
        stderr: 'ENOENT',
        stdout: '',
        unavailable: false,
      },
    )

    mockState.spawnImpl = () => {
      const promise = Promise.reject(
        'raw failure',
      ) as Promise<MockChildResult> & {
        process: { stdin?: { end: (chunk: string) => void } }
      }
      promise.process = {}
      return promise
    }
    const nonErrResult = await spawnAiAgent(baseOptions())
    assert.equal(nonErrResult.exitCode, 1)
    assert.equal(nonErrResult.stderr, 'raw failure')
  })
})

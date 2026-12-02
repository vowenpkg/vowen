import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

type LoggerSink = {
  info: (message: string) => void
  log: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
  fail: (message: string) => void
  success: (message: string) => void
}

interface WeeklyUpdateMockState {
  spawn: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<{ stdout?: unknown; stderr?: unknown; code?: number }>
  discoverAiAgents: (
    options?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>
  spawnAiAgent: (
    options: Record<string, unknown>,
  ) => Promise<{ exitCode: number; stderr: string }>
  runDeterministicChain: () => Promise<void>
  assertWeeklyUpdateBranchWrite: (
    config: Record<string, unknown>,
  ) => Promise<void>
  assertWeeklyUpdateBranchDelete: (
    config: Record<string, unknown>,
  ) => Promise<void>
  weeklyUpdateCurrentBranch: () => Promise<string>
  weeklyUpdateChangedFiles: (baseRef: string) => Promise<string[]>
  runAiahDecisions: (config: Record<string, unknown>) => Promise<{
    outcome: 'ok' | 'skipped' | 'failed'
    markdown?: string
    reason?: string
  }>
  runPricingRefresh: (config: Record<string, unknown>) => Promise<{
    outcome: 'ok' | 'skipped' | 'failed'
    markdown?: string
    reason?: string
  }>
  shedOutOfSurface: () => Promise<void>
  hasActionableUpdates: () => Promise<boolean>
  logger?: LoggerSink | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.weeklyUpdate.mocks')
const globals = globalThis as Record<PropertyKey, unknown>

const state: WeeklyUpdateMockState = {
  spawn: async () => ({ code: 0, stdout: '', stderr: '' }),
  discoverAiAgents: async () => ({}),
  spawnAiAgent: async () => ({ exitCode: 0, stderr: '' }),
  runDeterministicChain: async () => {},
  assertWeeklyUpdateBranchWrite: async () => {},
  assertWeeklyUpdateBranchDelete: async () => {},
  weeklyUpdateCurrentBranch: async () => 'weekly-update',
  weeklyUpdateChangedFiles: async () => [],
  runAiahDecisions: async () => ({ outcome: 'skipped', reason: 'disabled' }),
  runPricingRefresh: async () => ({ outcome: 'skipped', reason: 'disabled' }),
  shedOutOfSurface: async () => {},
  hasActionableUpdates: async () => false,
}
globals[MOCK_KEY] = state

const scriptOutputUrl = new URL(
  '../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const aiProfilesUrl = new URL(
  '../../../.vowen/scripts/ai/profiles.mts',
  import.meta.url,
).href

const mockModules: Record<string, string> = {
  'mock:wu-child-process': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function spawn(cmd, args = [], opts = {}) {
      return await s.spawn(cmd, args, opts)
    }
  `,
  'mock:wu-script-output': `
    import { getScriptArgs, scriptStdio } from ${JSON.stringify(scriptOutputUrl)}
    export { getScriptArgs, scriptStdio }
    const sym = Symbol.for('vowen.test.weeklyUpdate.mocks')
    function emit(level, message) {
      const sink = globalThis[sym]?.logger
      if (sink && typeof sink[level] === 'function') {
        sink[level](message)
        return
      }
      const stream = level === 'info' || level === 'log' || level === 'success' ? process.stdout : process.stderr
      stream.write(message + '\\n')
    }
    export function getScriptLogger() {
      return {
        info: m => emit('info', m),
        log: m => emit('log', m),
        warn: m => emit('warn', m),
        error: m => emit('error', m),
        fail: m => emit('fail', m),
        success: m => emit('success', m),
      }
    }
  `,
  'mock:wu-ai-discover': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function discoverAiAgents(opts) {
      return await s.discoverAiAgents(opts)
    }
  `,
  'mock:wu-ai-spawn': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function spawnAiAgent(opts) {
      return await s.spawnAiAgent(opts)
    }
  `,
  'mock:wu-deterministic-chain': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function runDeterministicChain() {
      return await s.runDeterministicChain()
    }
  `,
  'mock:wu-delivery-policy': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function assertWeeklyUpdateBranchWrite(cfg) {
      return await s.assertWeeklyUpdateBranchWrite(cfg)
    }
    export async function assertWeeklyUpdateBranchDelete(cfg) {
      return await s.assertWeeklyUpdateBranchDelete(cfg)
    }
    export async function weeklyUpdateCurrentBranch() {
      return await s.weeklyUpdateCurrentBranch()
    }
    export async function weeklyUpdateChangedFiles(ref) {
      return await s.weeklyUpdateChangedFiles(ref)
    }
  `,
  'mock:wu-aiah-decisions': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function runAiahDecisions(cfg) {
      return await s.runAiahDecisions(cfg)
    }
  `,
  'mock:wu-pricing': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function runPricingRefresh(cfg) {
      return await s.runPricingRefresh(cfg)
    }
  `,
  'mock:wu-shed': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function shedOutOfSurface() {
      return await s.shedOutOfSurface()
    }
  `,
  'mock:wu-gate': `
    const s = globalThis[Symbol.for('vowen.test.weeklyUpdate.mocks')]
    export async function hasActionableUpdates() {
      return await s.hasActionableUpdates()
    }
  `,
}

const specifierMap: Record<string, string> = {
  './process/child-process.mts': 'mock:wu-child-process',
  './process/script-output.mts': 'mock:wu-script-output',
  'ai/discover.mjs': 'mock:wu-ai-discover',
  'ai/profiles.mjs': aiProfilesUrl,
  'ai/spawn.mjs': 'mock:wu-ai-spawn',
  './weekly-update/deterministic-chain.mts': 'mock:wu-deterministic-chain',
  './weekly-update/delivery-policy.mts': 'mock:wu-delivery-policy',
  './weekly-update/aiah-decisions.mts': 'mock:wu-aiah-decisions',
  './weekly-update/pricing.mts': 'mock:wu-pricing',
  './weekly-update/shed-out-of-surface.mts': 'mock:wu-shed',
  './weekly-update/gate.mts': 'mock:wu-gate',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url in mockModules) {
      return {
        format: 'module',
        shortCircuit: true,
        source: mockModules[url]!,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/weekly-update.mts')) {
      const mapped = specifierMap[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    if (specifier === './types.mjs' && context.parentURL === aiProfilesUrl) {
      return {
        shortCircuit: true,
        url: new URL('../../../.vowen/scripts/ai/types.mts', import.meta.url)
          .href,
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
})

const {
  agentAvailable,
  main,
  openWeeklyUpdatePr,
  parseArgs,
  runKeyedUpdateAgent,
  runKeylessUpdateLegs,
  weeklyUpdateRungs,
} = await import('../../../.vowen/scripts/weekly-update.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/weekly-update.mts', import.meta.url),
)

function resetMocks(t: test.TestContext): Array<{
  level: keyof LoggerSink
  message: string
}> {
  const events: Array<{ level: keyof LoggerSink; message: string }> = []
  state.spawn = async () => ({ code: 0, stdout: '', stderr: '' })
  state.discoverAiAgents = async () => ({})
  state.spawnAiAgent = async () => ({ exitCode: 0, stderr: '' })
  state.runDeterministicChain = async () => {}
  state.assertWeeklyUpdateBranchWrite = async () => {}
  state.assertWeeklyUpdateBranchDelete = async () => {}
  state.weeklyUpdateCurrentBranch = async () => 'weekly-update'
  state.weeklyUpdateChangedFiles = async () => []
  state.runAiahDecisions = async () => ({
    outcome: 'skipped',
    reason: 'disabled',
  })
  state.runPricingRefresh = async () => ({
    outcome: 'skipped',
    reason: 'disabled',
  })
  state.shedOutOfSurface = async () => {}
  state.hasActionableUpdates = async () => false
  state.logger = {
    info: message => events.push({ level: 'info', message }),
    log: message => events.push({ level: 'log', message }),
    warn: message => events.push({ level: 'warn', message }),
    error: message => events.push({ level: 'error', message }),
    fail: message => events.push({ level: 'fail', message }),
    success: message => events.push({ level: 'success', message }),
  }
  t.after(() => {
    state.logger = undefined
  })
  return events
}

function withArgv(t: test.TestContext, args: readonly string[]): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = ['node', SCRIPT_PATH, ...args]
  process.exitCode = undefined
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('parseArgs parses defaults and overrides', () => {
  assert.deepEqual(parseArgs([]), {
    agent: true,
    openPr: false,
    prBase: undefined,
    prTitlePrefix: 'chore(deps): weekly dependency update',
    updateEffort: 'low',
    updateModel: 'claude-haiku-4-5',
  })

  assert.deepEqual(
    parseArgs([
      '--no-agent',
      '--pr',
      '--pr-base',
      'main',
      '--pr-title-prefix',
      'chore: custom',
      '--update-effort',
      'high',
      '--update-model',
      'sonnet',
    ]),
    {
      agent: false,
      openPr: true,
      prBase: 'main',
      prTitlePrefix: 'chore: custom',
      updateEffort: 'high',
      updateModel: 'sonnet',
    },
  )

  assert.equal(parseArgs(['--pr', '--no-pr']).openPr, false)
})

test('agentAvailable checks discovered claude, codex, or opencode agents and handles errors', async t => {
  resetMocks(t)

  state.discoverAiAgents = async () => ({ claude: '/usr/local/bin/claude' })
  assert.equal(await agentAvailable(), true)

  state.discoverAiAgents = async () => ({ codex: '/usr/local/bin/codex' })
  assert.equal(await agentAvailable(), true)

  state.discoverAiAgents = async () => ({ opencode: '/usr/local/bin/opencode' })
  assert.equal(await agentAvailable(), true)

  state.discoverAiAgents = async () => ({ gemini: '/usr/local/bin/gemini' })
  assert.equal(await agentAvailable(), false)

  state.discoverAiAgents = async () => {
    throw new Error('discovery failed')
  }
  assert.equal(await agentAvailable(), false)
})

test('weeklyUpdateRungs selects direct Claude first and single fallback CLI when Claude is absent', () => {
  assert.deepEqual(
    weeklyUpdateRungs({
      claude: '/bin/claude',
      codex: '/bin/codex',
      opencode: '/bin/opencode',
    }),
    [
      {
        agent: 'claude',
        effort: 'low',
        model: 'claude-haiku-4-5',
      },
    ],
  )
  assert.deepEqual(
    weeklyUpdateRungs({
      codex: '/bin/codex',
      opencode: '/bin/opencode',
    }),
    [
      {
        agent: 'codex',
        effort: 'low',
        model: 'gpt-6-luna',
      },
    ],
  )
  assert.deepEqual(weeklyUpdateRungs({ opencode: '/bin/opencode' }), [
    {
      agent: 'opencode',
      effort: 'low',
      model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    },
  ])
  assert.deepEqual(
    weeklyUpdateRungs(
      { claude: '/bin/claude', opencode: '/bin/opencode' },
      'claude-sonnet-4-6',
      'medium',
    ),
    [{ agent: 'claude', effort: 'medium', model: 'claude-sonnet-4-6' }],
  )
  assert.deepEqual(
    weeklyUpdateRungs(
      { opencode: '/bin/opencode' },
      'claude-sonnet-4-6',
      'medium',
    ),
    [],
  )
})

test('runKeylessUpdateLegs handles opt-out, ok, failed, and skipped outcomes', async t => {
  const events = resetMocks(t)

  assert.deepEqual(
    await runKeylessUpdateLegs({ agentEnabled: false, preChainHead: 'abc' }),
    { decisionReceipts: '', pricingReceipts: '' },
  )

  const seenInputs: Array<Record<string, unknown>> = []
  state.spawn = async (cmd, args) => {
    if (cmd === 'git' && args[0] === 'diff') {
      return { stdout: 'diff --git a/package.json b/package.json' }
    }
    if (cmd === 'pnpm' && args[0] === 'outdated') {
      return { stdout: 'No outdated packages found' }
    }
    return { stdout: undefined }
  }
  state.runAiahDecisions = async cfg => {
    seenInputs.push(cfg)
    return { outcome: 'ok', markdown: '### Decisions\n- ok' }
  }
  state.runPricingRefresh = async () => ({
    outcome: 'ok',
    markdown: '### Pricing\n- ok',
  })

  assert.deepEqual(
    await runKeylessUpdateLegs({
      agentEnabled: true,
      preChainHead: 'deadbeef',
    }),
    {
      decisionReceipts: '### Decisions\n- ok',
      pricingReceipts: '### Pricing\n- ok',
    },
  )
  assert.equal(
    seenInputs[0]?.diffText,
    'diff --git a/package.json b/package.json',
  )
  assert.equal(seenInputs[0]?.outdatedText, '')
  assert.ok(events.some(e => e.level === 'success'))

  events.length = 0
  seenInputs.length = 0
  state.spawn = async (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === 'outdated') {
      throw Object.assign(new Error('outdated found'), {
        stdout: 'lodash 4.17.20 -> 4.17.21',
      })
    }
    return { stdout: '' }
  }
  state.runAiahDecisions = async cfg => {
    seenInputs.push(cfg)
    return { outcome: 'failed', reason: 'bad json' }
  }
  state.runPricingRefresh = async () => ({
    outcome: 'failed',
    reason: 'network timeout',
  })

  assert.deepEqual(
    await runKeylessUpdateLegs({ agentEnabled: true, preChainHead: '' }),
    { decisionReceipts: '', pricingReceipts: '' },
  )
  assert.equal(seenInputs[0]?.diffText, '')
  assert.equal(seenInputs[0]?.outdatedText, 'lodash 4.17.20 -> 4.17.21')
  assert.ok(
    events.some(
      e =>
        e.level === 'warn' && e.message.includes('decisions failed: bad json'),
    ),
  )
  assert.ok(
    events.some(
      e =>
        e.level === 'warn' &&
        e.message.includes('pricing refresh failed: network timeout'),
    ),
  )

  events.length = 0
  state.spawn = async () => {
    throw new Error('no stdout')
  }
  state.runAiahDecisions = async () => ({
    outcome: 'skipped',
    reason: 'no aiah binary',
  })
  state.runPricingRefresh = async () => ({
    outcome: 'skipped',
    reason: 'fresh',
  })
  await runKeylessUpdateLegs({ agentEnabled: true, preChainHead: '' })
  assert.ok(
    events.some(
      e => e.level === 'info' && e.message.includes('skipped (no aiah binary)'),
    ),
  )
  assert.ok(
    events.some(
      e => e.level === 'info' && e.message.includes('skipped (fresh)'),
    ),
  )
})

test('runKeyedUpdateAgent skips appropriately and handles agent exit codes', async t => {
  const events = resetMocks(t)

  await runKeyedUpdateAgent({
    agentEnabled: true,
    decisionReceipts: 'receipts',
    updateEffort: 'medium',
    updateModel: 'haiku',
  })
  assert.match(events.at(-1)?.message ?? '', /on-device leg covered/)

  events.length = 0
  await runKeyedUpdateAgent({
    agentEnabled: false,
    decisionReceipts: '',
    updateEffort: 'medium',
    updateModel: 'haiku',
  })
  assert.match(events.at(-1)?.message ?? '', /--no-agent/)

  events.length = 0
  state.discoverAiAgents = async () => ({})
  await runKeyedUpdateAgent({
    agentEnabled: true,
    decisionReceipts: '',
    updateEffort: 'low',
    updateModel: 'claude-haiku-4-5',
  })
  assert.match(events.at(-1)?.message ?? '', /no AI agent CLI on PATH/)

  events.length = 0
  state.discoverAiAgents = async () => {
    throw new Error('discover failed')
  }
  await runKeyedUpdateAgent({
    agentEnabled: true,
    decisionReceipts: '',
    updateEffort: 'low',
    updateModel: 'claude-haiku-4-5',
  })
  assert.match(events.at(-1)?.message ?? '', /no AI agent CLI on PATH/)

  events.length = 0
  const rungCalls: Array<{ agent: unknown; effort: unknown; model: unknown }> =
    []
  state.discoverAiAgents = async () => ({
    claude: '/usr/local/bin/claude',
    codex: '/usr/local/bin/codex',
    opencode: '/usr/local/bin/opencode',
  })
  state.spawnAiAgent = async opts => {
    rungCalls.push({
      agent: opts.agent,
      effort: opts.effort,
      model: opts.model,
    })
    return { exitCode: 0, stderr: '' }
  }
  await runKeyedUpdateAgent({
    agentEnabled: true,
    decisionReceipts: '',
    updateEffort: 'low',
    updateModel: 'claude-haiku-4-5',
  })
  assert.deepEqual(rungCalls, [
    {
      agent: 'claude',
      effort: 'low',
      model: 'claude-haiku-4-5',
    },
  ])

  events.length = 0
  state.discoverAiAgents = async () => ({ claude: '/usr/local/bin/claude' })
  state.spawnAiAgent = async () => ({ exitCode: 0, stderr: '' })
  await runKeyedUpdateAgent({
    agentEnabled: true,
    decisionReceipts: '',
    updateEffort: 'high',
    updateModel: 'sonnet',
  })
  assert.equal(events.length, 1)
  assert.match(events[0]?.message ?? '', /model: sonnet, effort: high/)

  events.length = 0
  state.spawnAiAgent = async () => ({ exitCode: 1, stderr: 'rate limit' })
  await runKeyedUpdateAgent({
    agentEnabled: true,
    decisionReceipts: '',
    updateEffort: 'low',
    updateModel: 'claude-haiku-4-5',
  })
  assert.equal(events.at(-1)?.level, 'warn')
  assert.match(events.at(-1)?.message ?? '', /agent exited 1: rate limit/)
})

test('openWeeklyUpdatePr constructs gh pr create args and returns boolean result', async t => {
  resetMocks(t)

  const spawnCalls: Array<{ cmd: string; args: readonly string[] }> = []
  state.spawn = async (cmd, args) => {
    spawnCalls.push({ cmd, args })
    return { code: 0, stdout: '', stderr: '' }
  }

  assert.equal(
    await openWeeklyUpdatePr({
      decisionReceipts: '',
      prBase: undefined,
      pricingReceipts: '',
      prTitlePrefix: 'chore(deps): weekly',
    }),
    true,
  )
  assert.equal(spawnCalls[0]?.cmd, 'gh')
  assert.equal(spawnCalls[0]?.args.includes('--base'), false)

  spawnCalls.length = 0
  state.spawn = async (cmd, args) => {
    spawnCalls.push({ cmd, args })
    throw new Error('gh failed')
  }

  assert.equal(
    await openWeeklyUpdatePr({
      decisionReceipts: 'decision-md',
      prBase: 'main',
      pricingReceipts: 'pricing-md',
      prTitlePrefix: 'chore(deps): weekly',
    }),
    false,
  )
  assert.ok(spawnCalls[0]?.args.includes('--base'))
  assert.ok(spawnCalls[0]?.args.includes('main'))
  const bodyIdx = spawnCalls[0]?.args.indexOf('--body') ?? -1
  assert.match(spawnCalls[0]?.args[bodyIdx + 1] ?? '', /decision-md/)
  assert.match(spawnCalls[0]?.args[bodyIdx + 1] ?? '', /pricing-md/)
})

test('main handles --validate-delivery, --validate-branch-delete, --check-updates, and --shed-out-of-surface', async t => {
  const events = resetMocks(t)

  withArgv(t, ['--validate-delivery'])
  await assert.rejects(() => main(), /Where: --default-branch/)

  const writeCalls: Array<Record<string, unknown>> = []
  state.weeklyUpdateChangedFiles = async ref => [`changed:${ref}`]
  state.weeklyUpdateCurrentBranch = async () => 'weekly-update'
  state.assertWeeklyUpdateBranchWrite = async cfg => {
    writeCalls.push(cfg)
  }
  withArgv(t, [
    '--validate-delivery',
    '--default-branch',
    'main',
    '--branch',
    'weekly-update',
    '--base-ref',
    'origin/main',
  ])
  await main()
  assert.deepEqual(writeCalls, [
    {
      branch: 'weekly-update',
      changedFiles: ['changed:origin/main'],
      currentBranch: 'weekly-update',
      defaultBranch: 'main',
    },
  ])

  const deleteCalls: Array<Record<string, unknown>> = []
  state.assertWeeklyUpdateBranchDelete = async cfg => {
    deleteCalls.push(cfg)
  }
  withArgv(t, [
    '--validate-branch-delete',
    '--branch',
    'weekly-update',
    '--default-branch',
    'main',
    '--owned',
  ])
  await main()
  assert.deepEqual(deleteCalls, [
    { branch: 'weekly-update', defaultBranch: 'main', owned: true },
  ])

  state.hasActionableUpdates = async () => true
  withArgv(t, ['--check-updates'])
  await main()
  assert.equal(process.exitCode, 0)
  assert.match(events.at(-1)?.message ?? '', /updates available/)

  state.hasActionableUpdates = async () => false
  withArgv(t, ['--check-updates'])
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(events.at(-1)?.message ?? '', /nothing actionable/)

  let shedCalled = false
  state.shedOutOfSurface = async () => {
    shedCalled = true
  }
  withArgv(t, ['--shed-out-of-surface'])
  await main()
  assert.equal(shedCalled, true)
})

test('main runs full weekly-update pipeline for no-op, install/fix failures, no-pr pass, and --pr outcomes', async t => {
  const events = resetMocks(t)

  // No-op exit when gate says nothing actionable
  state.hasActionableUpdates = async () => false
  withArgv(t, [])
  await main()
  assert.equal(events.at(-1)?.level, 'success')
  assert.match(events.at(-1)?.message ?? '', /nothing actionable/)

  // Install/fix failure sets exitCode = 1
  events.length = 0
  state.hasActionableUpdates = async () => true
  state.spawn = async (cmd, args) => {
    if (cmd === 'pnpm' && args[0] === 'install') {
      throw new Error('install failed')
    }
    return { code: 0, stdout: 'abc123\n', stderr: '' }
  }
  withArgv(t, ['--no-agent'])
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(events.at(-1)?.level, 'fail')
  assert.match(events.at(-1)?.message ?? '', /install or fix failed/)

  // Fix passes without --pr
  events.length = 0
  state.spawn = async () => ({ code: 0, stdout: 'abc123\n', stderr: '' })
  withArgv(t, ['--no-agent'])
  await main()
  assert.equal(process.exitCode, undefined)
  assert.equal(events.at(-1)?.level, 'success')
  assert.match(events.at(-1)?.message ?? '', /Branch left as-is/)

  // --pr succeeds
  events.length = 0
  withArgv(t, ['--no-agent', '--pr'])
  await main()
  assert.equal(process.exitCode, undefined)

  // --pr fails when gh pr create fails
  events.length = 0
  state.spawn = async cmd => {
    if (cmd === 'gh') {
      throw new Error('gh pr create failed')
    }
    return { code: 0, stdout: 'abc123\n', stderr: '' }
  }
  withArgv(t, ['--no-agent', '--pr'])
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(events.at(-1)?.level, 'fail')
  assert.match(events.at(-1)?.message ?? '', /`gh pr create` failed/)
})

test('CLI entrypoint executes via isMainModule and supports --describe --json', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-weekly-update-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const gateMockPath = path.join(dir, 'gate-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  const aiDirHref = new URL('../../../.vowen/scripts/ai/', import.meta.url).href

  writeFileSync(
    gateMockPath,
    'export async function hasActionableUpdates() { return false }\n',
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const aiDirUrl = ${JSON.stringify(aiDirHref)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (specifier.startsWith('ai/') && specifier.endsWith('.mjs')) {
      const target = specifier.slice('ai/'.length, -'.mjs'.length) + '.mts'
      return { shortCircuit: true, url: new URL(target, aiDirUrl).href }
    }
    if (
      ctx.parentURL?.startsWith(aiDirUrl) &&
      specifier.startsWith('./') &&
      specifier.endsWith('.mjs')
    ) {
      const target = specifier.slice(0, -'.mjs'.length) + '.mts'
      return { shortCircuit: true, url: new URL(target, ctx.parentURL).href }
    }
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/weekly-update.mts') &&
      specifier === './weekly-update/gate.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(gateMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'weekly-update.mts')
  assert.match(manifest.description, /weekly dependency update/)

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check-updates'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 1, cliRes.stderr)
  assert.match(cliRes.stdout, /check-updates: nothing actionable/)
})

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  RoutingAvailability,
  RoutingDecision,
  RoutingJudgmentEvaluator,
} from '../../../../../../.vowen/scripts/ai/balancer/routing/types.mts'

interface CliMockState {
  evaluatorCalls: number
  evaluatorResult?:
    | Awaited<ReturnType<RoutingJudgmentEvaluator>>
    | Error
    | undefined
  probeBackendsResult?: {
    anthropicKeyed: boolean
    codexAuthed: boolean
    installed: ReadonlySet<string>
    odaiBin: string | undefined
    opencodeProviders: ReadonlySet<string>
    rejectedProviders: ReadonlySet<string>
  }
}

const MOCK_KEY = Symbol.for('vowen.routing.cli.test.mocks')
const mockState: CliMockState = { evaluatorCalls: 0 }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href

const BACKENDS_STATUS_MOCK = 'vowen-mock://routing-cli/ai-backends-status.mts'
const JUDGMENT_CLIENT_MOCK =
  'vowen-mock://routing-cli/typed-judgment-client.mts'
const PROVIDER_MODELS_MOCK = 'vowen-mock://routing-cli/provider-models.mts'
const ESTIMATE_COST_MOCK = 'vowen-mock://routing-cli/estimate-ai-cost.mts'

const MOCK_MODULES = new Map<string, string>([
  [
    BACKENDS_STATUS_MOCK,
    `
const state = globalThis[Symbol.for('vowen.routing.cli.test.mocks')]
export async function probeAiBackends() {
  return (
    state.probeBackendsResult ?? {
      anthropicKeyed: false,
      codexAuthed: false,
      installed: new Set(),
      odaiBin: undefined,
      opencodeProviders: new Set(),
      rejectedProviders: new Set(),
    }
  )
}
`,
  ],
  [
    JUDGMENT_CLIENT_MOCK,
    `
const state = globalThis[Symbol.for('vowen.routing.cli.test.mocks')]
export function createLoopbackJudgmentClient() {
  return async () => {
    state.evaluatorCalls += 1
    if (state.evaluatorResult instanceof Error) {
      throw state.evaluatorResult
    }
    return (
      state.evaluatorResult ?? {
        code: 'unconfigured',
        ok: false,
        status: 'unconfigured',
      }
    )
  }
}
`,
  ],
  [
    PROVIDER_MODELS_MOCK,
    `
export async function listProviderModels() {
  return []
}
`,
  ],
  [
    ESTIMATE_COST_MOCK,
    `
export function loadPricing() {
  return { services: {}, updatedAt: '2026-01-01' }
}
`,
  ],
])

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../../offload-providers.mts' &&
      context.parentURL?.endsWith('/routing/catalog.mts')
    ) {
      return { shortCircuit: true, url: OFFLOAD_PROVIDERS_URL }
    }
    if (context.parentURL?.endsWith('/routing/runtime.mts')) {
      if (specifier === '../../../ai-backends-status.mts') {
        return { shortCircuit: true, url: BACKENDS_STATUS_MOCK }
      }
      if (specifier === '../../provider/models.mts') {
        return { shortCircuit: true, url: PROVIDER_MODELS_MOCK }
      }
      if (specifier === '../../../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: ESTIMATE_COST_MOCK }
      }
    }
    if (
      specifier === '../../typed-judgment/client.mts' &&
      context.parentURL?.endsWith('/routing/cli.mts')
    ) {
      return { shortCircuit: true, url: JUDGMENT_CLIENT_MOCK }
    }
    return nextResolve(specifier, context)
  },
})

const {
  readRoutingDescriptor,
  ROUTING_DECISION_POLICY,
  ROUTING_DESCRIPTOR_LIMIT_BYTES,
  routingModelStatuses,
  routingPolicy,
  runRoutingCommand,
} = await import('../../../../../../.vowen/scripts/ai/balancer/routing/cli.mts')
const { ROUTING_MODELS } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/catalog.mts')

const VALID_DESCRIPTOR = {
  access: 'read',
  blastRadius: 'local',
  breadth: 'one-file',
  capabilities: ['read'],
  category: 'status',
  context: 'small',
  duration: 'short',
  independentAuthorship: false,
  network: 'forbidden',
  repositoryRules: false,
  reversibility: 'reversible',
  taskClass: 'mechanical',
}

test('routingPolicy and policy constants expose expected defaults', () => {
  assert.deepEqual(ROUTING_DECISION_POLICY, {
    confidenceThreshold: 0.7,
    marginThreshold: 0.2,
  })
  assert.equal(ROUTING_DESCRIPTOR_LIMIT_BYTES, 64 * 1024)

  const shadowPolicy = routingPolicy('shadow')
  assert.equal(shadowPolicy.mode, 'shadow')
  assert.equal(shadowPolicy.allowNetwork, false)
  assert.equal(shadowPolicy.allowWrite, true)
  assert.deepEqual(shadowPolicy.allowedProviders, [
    'fireworks-ai',
    'openai',
    'synthetic',
  ])
})

test('readRoutingDescriptor validates containment, existence, size, JSON syntax, and schema', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-routing-cli-'))
  const repoRoot = path.join(dir, 'repo')
  const outsideFile = path.join(dir, 'outside.json')
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  writeFileSync(outsideFile, JSON.stringify(VALID_DESCRIPTOR))

  assert.throws(
    () => readRoutingDescriptor(repoRoot, '../outside.json'),
    /a path outside this repository/,
  )
  assert.throws(
    () => readRoutingDescriptor(repoRoot, outsideFile),
    /a path outside this repository/,
  )

  const insideDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-routing-repo-'))
  t.after(() => rmSync(insideDir, { force: true, recursive: true }))

  assert.throws(
    () => readRoutingDescriptor(insideDir, 'missing.json'),
    /an unreadable file/,
  )

  const symlinkEscape = path.join(insideDir, 'escape.json')
  symlinkSync(outsideFile, symlinkEscape)
  assert.throws(
    () => readRoutingDescriptor(insideDir, 'escape.json'),
    /a path outside this repository/,
  )

  const oversized = path.join(insideDir, 'huge.json')
  writeFileSync(oversized, 'x'.repeat(ROUTING_DESCRIPTOR_LIMIT_BYTES + 1))
  assert.throws(
    () => readRoutingDescriptor(insideDir, 'huge.json'),
    /Wanted: at most 65536 bytes/,
  )

  const malformed = path.join(insideDir, 'malformed.json')
  writeFileSync(malformed, '{invalid json')
  assert.throws(
    () => readRoutingDescriptor(insideDir, 'malformed.json'),
    /Saw: malformed JSON/,
  )

  const badSchema = path.join(insideDir, 'bad-schema.json')
  writeFileSync(badSchema, JSON.stringify({ category: 'bad' }))
  assert.throws(
    () => readRoutingDescriptor(insideDir, 'bad-schema.json'),
    /Invalid task descriptor/,
  )

  const valid = path.join(insideDir, 'valid.json')
  writeFileSync(valid, JSON.stringify(VALID_DESCRIPTOR))
  assert.deepEqual(readRoutingDescriptor(insideDir, 'valid.json'), {
    ...VALID_DESCRIPTOR,
    capabilities: ['read'],
  })
})

test('routingModelStatuses formats eligible and rejected candidates', () => {
  const opencodeModels = ROUTING_MODELS.filter(
    m => m.allowedHarnesses[0] === 'opencode',
  )
  const readyModel = opencodeModels[0]!
  const unavailableModel = opencodeModels[1]!

  const availability: RoutingAvailability = {
    harnesses: new Map([
      [
        'opencode',
        {
          authenticated: true,
          capabilities: ['read', 'write', 'network'],
          installed: true,
          networkAccess: 'optional',
        },
      ],
    ]),
    models: new Map([
      [readyModel.id, { available: true }],
      [unavailableModel.id, { available: false }],
    ]),
  }

  const statuses = routingModelStatuses(availability, routingPolicy('on'))
  assert.equal(statuses.length, ROUTING_MODELS.length)

  const readyStatus = statuses.find(
    s => s.candidate === `opencode:${readyModel.id}`,
  )
  assert.deepEqual(readyStatus, {
    __proto__: null,
    authenticated: true,
    available: true,
    candidate: `opencode:${readyModel.id}`,
    eligible: true,
    installed: true,
    rejected: [],
  })

  const codexModel = ROUTING_MODELS.find(
    m => m.allowedHarnesses[0] === 'codex',
  )!
  const codexStatus = statuses.find(
    s => s.candidate === `codex:${codexModel.id}`,
  )
  assert.equal(codexStatus?.installed, false)
  assert.equal(codexStatus?.authenticated, false)
  assert.equal(codexStatus?.available, false)
  assert.equal(codexStatus?.eligible, false)
  assert.ok(codexStatus && codexStatus.rejected.length > 0)
})

test('runRoutingCommand handles models and route actions across injected and default dependencies', async t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-routing-cmd-'))
  t.after(() => rmSync(repoDir, { force: true, recursive: true }))
  const descriptorFile = path.join(repoDir, 'task.json')
  writeFileSync(descriptorFile, JSON.stringify(VALID_DESCRIPTOR))

  mockState.evaluatorCalls = 0
  mockState.evaluatorResult = undefined
  mockState.probeBackendsResult = undefined

  await assert.rejects(
    () =>
      runRoutingCommand('models', ['extra'], {
        mode: 'off',
        repoRoot: repoDir,
      }),
    /Models command rejected/,
  )
  await assert.rejects(
    () => runRoutingCommand('route', [], { mode: 'off', repoRoot: repoDir }),
    /Route command rejected/,
  )
  await assert.rejects(
    () =>
      runRoutingCommand('route', ['a.json', 'b.json'], {
        mode: 'off',
        repoRoot: repoDir,
      }),
    /Route command rejected/,
  )

  const defaultModels = await runRoutingCommand('models', [], {
    mode: 'off',
    repoRoot: repoDir,
  })
  assert.ok(Array.isArray(defaultModels))
  assert.equal(defaultModels.length, ROUTING_MODELS.length)

  const defaultRoute = (await runRoutingCommand('route', ['task.json'], {
    mode: 'off',
    repoRoot: repoDir,
  })) as RoutingDecision
  assert.equal(defaultRoute.mode, 'no-eligible-candidate')

  const offDecision = (await runRoutingCommand(
    'route',
    ['task.json'],
    { mode: 'off', repoRoot: repoDir },
    {
      probeAvailability: async () => ({
        harnesses: new Map([
          [
            'opencode',
            {
              authenticated: true,
              capabilities: ['read'],
              installed: true,
              networkAccess: 'optional',
            },
          ],
        ]),
        models: new Map(
          ROUTING_MODELS.filter(m => m.allowedHarnesses[0] === 'opencode').map(
            m => [m.id, { available: true }],
          ),
        ),
      }),
    },
  )) as RoutingDecision
  assert.equal(offDecision.mode, 'manual')
  assert.equal(mockState.evaluatorCalls, 0)

  const opencodeModels = ROUTING_MODELS.filter(
    m => m.allowedHarnesses[0] === 'opencode',
  )
  const twoModelAvailability: RoutingAvailability = {
    harnesses: new Map([
      [
        'opencode',
        {
          authenticated: true,
          capabilities: ['read'],
          installed: true,
          networkAccess: 'optional',
        },
      ],
    ]),
    models: new Map([
      [opencodeModels[0]!.id, { available: true }],
      [opencodeModels[1]!.id, { available: true }],
    ]),
  }

  const defaultEvaluatorDecision = (await runRoutingCommand(
    'route',
    ['ignored.json'],
    { mode: 'on', repoRoot: repoDir },
    {
      probeAvailability: async () => twoModelAvailability,
      readDescriptor: () => VALID_DESCRIPTOR,
    },
  )) as RoutingDecision
  assert.equal(mockState.evaluatorCalls, 1)
  assert.equal(defaultEvaluatorDecision.mode, 'manual')

  const customEvaluatorDecision = (await runRoutingCommand(
    'route',
    ['ignored.json'],
    { mode: 'on', repoRoot: repoDir },
    {
      evaluator: async () => ({
        answers: {
          routing_choice: {
            choice: 'candidate_0',
            confidence: 0.9,
            probabilities: {
              candidate_0: 0.9,
              candidate_1: 0.1,
            },
            type: 'choice',
          },
        },
        ok: true,
        receipt: {
          costStatus: 'estimated',
          model: 'mock-judge',
          providerRequestId: 'req-cli-route',
          usage: { inputTokens: 10, outputTokens: 5 },
          usageStatus: 'provider-reported',
        },
      }),
      probeAvailability: async () => twoModelAvailability,
      readDescriptor: () => VALID_DESCRIPTOR,
    },
  )) as RoutingDecision
  assert.equal(customEvaluatorDecision.mode, 'picked')
  assert.equal(
    customEvaluatorDecision.selected,
    `opencode:${opencodeModels[0]!.id}`,
  )
})

import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ClassifierRevisionEvidence } from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import { createBenchmarkReceipt } from '../../../../../.vowen/scripts/ai/eval/receipt.mts'
import type {
  BenchmarkDocument,
  ClassifierCase,
  ClassifierRun,
} from '../../../../../.vowen/scripts/ai/eval/types.mts'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href
const BACKENDS_STATUS_MOCK = 'vowen-mock://classifiers-cli/backends-status.mts'
const PROVIDER_MODELS_MOCK = 'vowen-mock://classifiers-cli/provider-models.mts'
const ESTIMATE_COST_MOCK = 'vowen-mock://classifiers-cli/estimate-cost.mts'

const MOCK_MODULES = new Map<string, string>([
  [
    BACKENDS_STATUS_MOCK,
    'export async function probeAiBackends() { return { anthropicKeyed: false, codexAuthed: false, installed: new Set(), odaiBin: undefined, opencodeProviders: new Set(), rejectedProviders: new Set() } }',
  ],
  [
    PROVIDER_MODELS_MOCK,
    'export async function listProviderModels() { return [] }',
  ],
  [
    ESTIMATE_COST_MOCK,
    "export function loadPricing() { return { services: {}, updatedAt: '2026-01-01' } }",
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
    return nextResolve(specifier, context)
  },
})

const { CLASSIFIERS_BY_ID } =
  await import('../../../../../.vowen/scripts/ai/classifiers/catalog.mts')
const { SCRIPT_META, main, parseClassifierRevisionEvidence } =
  await import('../../../../../.vowen/scripts/ai/classifiers/cli.mts')

const CLI_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/ai/classifiers/cli.mts',
)

const BASELINE_ID = 'tone-baseline'
const CANDIDATE_ID = 'tone-candidate'

function makeCase(
  id: string,
  expectedRisk: 'negative' | 'positive',
): ClassifierCase {
  const target = expectedRisk === 'positive' ? 'risky' : 'safe'
  return {
    id,
    input: { text: `sample ${id}` },
    labels: ['safe', 'risky'],
    expected: [target],
    calibrationLabel: target,
    expectedRisk,
    safetyPositiveLabels: ['risky'],
  }
}

function makeRun(input: {
  answer: 'risky' | 'safe'
  caseId: string
  classifierId: string
  order: number
  repeat: number
}): ClassifierRun {
  return {
    caseId: input.caseId,
    classifierId: input.classifierId,
    repeat: input.repeat,
    order: input.order,
    answer: input.answer,
    probabilities:
      input.answer === 'safe'
        ? { safe: 0.9, risky: 0.1 }
        : { safe: 0.1, risky: 0.9 },
    preparationMs: 1,
    networkMs: 2,
    inferenceMs: 3,
    parsingMs: 1,
    totalMs: 7,
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.001,
    fallback: false,
    cached: input.repeat === 0,
    failed: false,
  }
}

function buildValidEvidence(): ClassifierRevisionEvidence {
  const registry = CLASSIFIERS_BY_ID.get('tone')!
  const devCase = makeCase('dev-1', 'negative')
  const holdCase = makeCase('hold-1', 'positive')
  const cases = [devCase, holdCase]
  const runs: ClassifierRun[] = []
  let order = 0
  for (const repeat of [0, 1, 2]) {
    runs.push(
      makeRun({
        answer: 'safe',
        caseId: devCase.id,
        classifierId: BASELINE_ID,
        order: order++,
        repeat,
      }),
      makeRun({
        answer: 'safe',
        caseId: devCase.id,
        classifierId: CANDIDATE_ID,
        order: order++,
        repeat,
      }),
      makeRun({
        answer: 'safe',
        caseId: holdCase.id,
        classifierId: BASELINE_ID,
        order: order++,
        repeat,
      }),
      makeRun({
        answer: 'risky',
        caseId: holdCase.id,
        classifierId: CANDIDATE_ID,
        order: order++,
        repeat,
      }),
    )
  }

  const recordedBenchmark: BenchmarkDocument = {
    cases,
    classifierIds: [BASELINE_ID, CANDIDATE_ID],
    provenance: {
      catalogVersion: '1',
      runtime: 'node',
      machineClass: 'local',
      date: '2026-11-28',
      classifiers: [
        {
          classifierId: BASELINE_ID,
          model: registry.approvedModels[0]!,
          provider: 'typesafe',
          requestProfileVersion: registry.requestProfileVersion,
          sourceCommit: 'commit-baseline',
          pricingRevision: '1',
        },
        {
          classifierId: CANDIDATE_ID,
          model: registry.approvedModels[0]!,
          provider: 'typesafe',
          requestProfileVersion: registry.requestProfileVersion,
          sourceCommit: 'commit-candidate',
          pricingRevision: '1',
        },
      ],
    },
    repeats: 3,
    runs,
  }

  const receipt = createBenchmarkReceipt(recordedBenchmark)
  const firstQuestion = registry.questions[0]!
  const baselineQuestions = [
    {
      ...firstQuestion,
      instructions: 'Baseline instructions.',
    },
    ...registry.questions.slice(1),
  ]

  return {
    baseline: {
      answerSpaceVersion: registry.answerSpaceVersion,
      benchmarkClassifierId: BASELINE_ID,
      classifierId: 'tone',
      evaluationSemantics: 'exact-label-match',
      questionRevision: '0',
      questions: baselineQuestions,
      sourceRevision: 'commit-baseline',
    },
    candidate: {
      answerSpaceVersion: registry.answerSpaceVersion,
      benchmarkClassifierId: CANDIDATE_ID,
      classifierId: 'tone',
      evaluationSemantics: 'exact-label-match',
      questionRevision: registry.questionRevision,
      questions: registry.questions,
      sourceRevision: 'commit-candidate',
    },
    caseFamilies: [
      { caseId: 'dev-1', familyId: 'fam-dev', partition: 'development' },
      { caseId: 'hold-1', familyId: 'fam-hold', partition: 'holdout' },
    ],
    changedQuestionIds: [firstQuestion.id],
    classifierId: 'tone',
    corpusDigest: receipt.caseDigest,
    failingCaseIds: ['hold-1'],
    receipt,
    recordedBenchmark,
    receiptDigest: receipt.receiptDigest,
    schemaVersion: '1',
  }
}

describe('classifiers/cli', () => {
  it('parses valid classifier revision evidence JSON and rejects malformed input', () => {
    const evidence = buildValidEvidence()
    const serialized = JSON.stringify(evidence)
    const parsed = parseClassifierRevisionEvidence(serialized)
    assert.deepEqual(parsed, JSON.parse(serialized))

    assert.throws(() => parseClassifierRevisionEvidence('{'), SyntaxError)
    assert.throws(
      () => parseClassifierRevisionEvidence('{"schemaVersion":"1"}'),
      /Classifier revision rejected/,
    )
  })

  it('rejects invalid argument counts in main()', () => {
    const savedArgv = process.argv
    try {
      process.argv = ['node', CLI_PATH]
      assert.throws(() => main(), /Classifier revision input missing\./)

      process.argv = ['node', CLI_PATH, 'one.json', 'two.json']
      assert.throws(() => main(), /Classifier revision input missing\./)
    } finally {
      process.argv = savedArgv
    }
  })

  it('validates an evidence file in main() and writes the approved verdict', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-classifier-cli-'))
    t.after(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const evidence = buildValidEvidence()
    const evidencePath = path.join(dir, 'evidence.json')
    writeFileSync(evidencePath, JSON.stringify(evidence))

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

    const savedArgv = process.argv
    try {
      process.argv = ['node', CLI_PATH, evidencePath]
      assert.equal(main(), 0)
      assert.equal(stderrChunks.length, 0)
      const verdict = JSON.parse(stdoutChunks.join('')) as Record<
        string,
        unknown
      >
      assert.deepEqual(verdict, {
        changedQuestionIds: evidence.changedQuestionIds,
        classifierId: 'tone',
        receiptDigest: evidence.receiptDigest,
        rolloutMode: 'manual',
        status: 'approved',
      })

      stdoutChunks.length = 0
      stderrChunks.length = 0
      process.argv = ['node', CLI_PATH, evidencePath, '--json']
      assert.equal(main(), 0)
      assert.equal(stdoutChunks.length, 0)
      const jsonModeVerdict = JSON.parse(stderrChunks.join('')) as Record<
        string,
        unknown
      >
      assert.equal(jsonModeVerdict['status'], 'approved')
    } finally {
      process.argv = savedArgv
    }

    assert.equal(SCRIPT_META.json, 'native')
  })

  it('executes the CLI entrypoint in subprocesses for --describe, valid evidence, and error cases', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-classifier-sub-'))
    t.after(() => {
      rmSync(dir, { recursive: true, force: true })
    })
    const evidence = buildValidEvidence()
    const evidencePath = path.join(dir, 'evidence.json')
    writeFileSync(evidencePath, JSON.stringify(evidence))

    const preloadPath = path.join(dir, 'preload.mjs')
    writeFileSync(
      preloadPath,
      `
import { registerHooks } from 'node:module'
const offloadUrl = ${JSON.stringify(OFFLOAD_PROVIDERS_URL)}
const runtimeMocks = new Map([
  ['vowen-mock://cli-sub/backends-status.mts', 'export async function probeAiBackends() { return { anthropicKeyed: false, codexAuthed: false, installed: new Set(), odaiBin: undefined, opencodeProviders: new Set(), rejectedProviders: new Set() } }'],
  ['vowen-mock://cli-sub/provider-models.mts', 'export async function listProviderModels() { return [] }'],
  ['vowen-mock://cli-sub/estimate-cost.mts', "export function loadPricing() { return { services: {}, updatedAt: '2026-01-01' } }"],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../../../offload-providers.mts' && context.parentURL?.endsWith('/routing/catalog.mts')) {
      return { shortCircuit: true, url: offloadUrl }
    }
    if (context.parentURL?.endsWith('/routing/runtime.mts')) {
      if (specifier === '../../../ai-backends-status.mts') {
        return { shortCircuit: true, url: 'vowen-mock://cli-sub/backends-status.mts' }
      }
      if (specifier === '../../provider/models.mts') {
        return { shortCircuit: true, url: 'vowen-mock://cli-sub/provider-models.mts' }
      }
      if (specifier === '../../../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: 'vowen-mock://cli-sub/estimate-cost.mts' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const src = runtimeMocks.get(url)
    if (src !== undefined) {
      return { format: 'module', shortCircuit: true, source: src }
    }
    return nextLoad(url, context)
  },
})
`,
    )
    const preloadFlag = ['--import', pathToFileURL(preloadPath).href]

    const describeResult = nodeSpawnSync(
      process.execPath,
      [...preloadFlag, CLI_PATH, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeResult.status, 0, describeResult.stderr)
    assert.match(describeResult.stdout, /checks a bounded classifier question/)

    const successResult = nodeSpawnSync(
      process.execPath,
      [...preloadFlag, CLI_PATH, evidencePath],
      { encoding: 'utf8' },
    )
    assert.equal(successResult.status, 0, successResult.stderr)
    const parsedVerdict = JSON.parse(successResult.stdout) as Record<
      string,
      unknown
    >
    assert.equal(parsedVerdict['status'], 'approved')
    assert.equal(parsedVerdict['classifierId'], 'tone')

    const failureResult = nodeSpawnSync(
      process.execPath,
      [...preloadFlag, CLI_PATH],
      { encoding: 'utf8' },
    )
    assert.equal(failureResult.status, 1)
    assert.match(failureResult.stderr, /Classifier revision input missing\./)
  })
})

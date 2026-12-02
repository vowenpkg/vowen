import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { CLASSIFIER_IDS } from '../../../../../.vowen/scripts/ai/classifiers/types.mts'
import type { JudgmentQuestion } from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href
const BACKENDS_STATUS_MOCK =
  'vowen-mock://classifiers-catalog/backends-status.mts'
const PROVIDER_MODELS_MOCK =
  'vowen-mock://classifiers-catalog/provider-models.mts'
const ESTIMATE_COST_MOCK = 'vowen-mock://classifiers-catalog/estimate-cost.mts'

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

const {
  CLASSIFIER_REGISTRY,
  CLASSIFIERS_BY_ID,
  classifierQuestionSnapshot,
  generatedClassifierQuestionSnapshot,
} = await import('../../../../../.vowen/scripts/ai/classifiers/catalog.mts')
const { validateClassifierRegistry } =
  await import('../../../../../.vowen/scripts/ai/classifiers/validation.mts')

const CLASSIFIERS_DIR = path.resolve(
  process.cwd(),
  '.vowen/scripts/ai/classifiers',
)
const CATALOG_PATH = path.join(CLASSIFIERS_DIR, 'catalog.mts')
const CATALOG_URL = pathToFileURL(CATALOG_PATH).href

function runCatalogImportWithMock(
  targetRelativeSpecifier: string,
  mockSource: string,
  tempDir: string,
): ReturnType<typeof nodeSpawnSync> {
  const preloadPath = path.join(tempDir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(CATALOG_URL)}
const mockUrl = 'vowen-mock://catalog-test/dependency.mts'
const offloadUrl = ${JSON.stringify(OFFLOAD_PROVIDERS_URL)}
const runtimeMocks = new Map([
  ['vowen-mock://catalog-test/backends-status.mts', 'export async function probeAiBackends() { return { anthropicKeyed: false, codexAuthed: false, installed: new Set(), odaiBin: undefined, opencodeProviders: new Set(), rejectedProviders: new Set() } }'],
  ['vowen-mock://catalog-test/provider-models.mts', 'export async function listProviderModels() { return [] }'],
  ['vowen-mock://catalog-test/estimate-cost.mts', "export function loadPricing() { return { services: {}, updatedAt: '2026-01-01' } }"],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === ${JSON.stringify(targetRelativeSpecifier)}) {
      return { format: 'module', shortCircuit: true, url: mockUrl }
    }
    if (specifier === '../../../offload-providers.mts' && context.parentURL?.endsWith('/routing/catalog.mts')) {
      return { shortCircuit: true, url: offloadUrl }
    }
    if (context.parentURL?.endsWith('/routing/runtime.mts')) {
      if (specifier === '../../../ai-backends-status.mts') {
        return { shortCircuit: true, url: 'vowen-mock://catalog-test/backends-status.mts' }
      }
      if (specifier === '../../provider/models.mts') {
        return { shortCircuit: true, url: 'vowen-mock://catalog-test/provider-models.mts' }
      }
      if (specifier === '../../../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: 'vowen-mock://catalog-test/estimate-cost.mts' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return { format: 'module', shortCircuit: true, source: ${JSON.stringify(mockSource)} }
    }
    const runtimeSource = runtimeMocks.get(url)
    if (runtimeSource !== undefined) {
      return { format: 'module', shortCircuit: true, source: runtimeSource }
    }
    return nextLoad(url, context)
  },
})
`,
  )
  return nodeSpawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preloadPath).href,
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(CATALOG_URL)})`,
    ],
    { encoding: 'utf8' },
  )
}

describe('classifiers/catalog', () => {
  it('registers every canonical classifier once and passes registry validation', () => {
    assert.ok(Object.isFrozen(CLASSIFIER_REGISTRY))
    assert.equal(CLASSIFIER_REGISTRY.length, CLASSIFIER_IDS.length)
    assert.equal(CLASSIFIERS_BY_ID.size, CLASSIFIER_IDS.length)
    for (const id of CLASSIFIER_IDS) {
      const entry = CLASSIFIERS_BY_ID.get(id)
      assert.ok(entry, `missing registry entry for ${id}`)
      assert.ok(Object.isFrozen(entry))
      assert.ok(Object.isFrozen(entry.approvedModels))
      assert.ok(Object.isFrozen(entry.labeledCorpus))
      assert.equal(
        entry.labeledCorpus.developmentFamily,
        `${id}-development-v1`,
      )
      assert.equal(entry.labeledCorpus.holdoutFamily, `${id}-holdout-v1`)
    }
    assert.doesNotThrow(() => validateClassifierRegistry())
  })

  it('captures expected generated and fixed question contracts across consumers', () => {
    const compaction = CLASSIFIERS_BY_ID.get('compaction')!
    assert.deepEqual(
      compaction.questions.map(question => question.id),
      ['tool_call_relevance', 'tool_result_relevance'],
    )
    assert.equal(compaction.questions[0]!.answerSpace.kind, 'generated')

    const browser = CLASSIFIERS_BY_ID.get('browser-advice')!
    assert.ok(
      browser.questions.some(
        question =>
          question.id === 'target_<operation>' &&
          question.answerSpace.kind === 'generated' &&
          question.answerSpace.contractVersion ===
            'browser-observation-actions-v1',
      ),
    )

    const tone = CLASSIFIERS_BY_ID.get('tone')!
    assert.ok(tone.questions.length > 0)
    assert.equal(tone.questions[0]!.answerSpace.kind, 'choice')
  })

  it('snapshots choice, noul, and score questions for fixed answer spaces', () => {
    const choiceQuestion: JudgmentQuestion = {
      criteria: { allow: 'Safe action.', deny: 'Unsafe action.' },
      instructions: 'Pick allow or deny.',
      statePaths: ['action.kind'],
      type: 'choice',
    }
    assert.deepEqual(classifierQuestionSnapshot('q_choice', choiceQuestion), {
      id: 'q_choice',
      instructions: 'Pick allow or deny.',
      statePaths: ['action.kind'],
      answerSpace: {
        criteria: { allow: 'Safe action.', deny: 'Unsafe action.' },
        kind: 'choice',
      },
    })

    const noulWithoutCriteria: JudgmentQuestion = {
      instructions: 'Check relevance.',
      statePaths: ['item'],
      type: 'noul',
    }
    assert.deepEqual(
      classifierQuestionSnapshot('q_noul_plain', noulWithoutCriteria),
      {
        id: 'q_noul_plain',
        instructions: 'Check relevance.',
        statePaths: ['item'],
        answerSpace: { kind: 'noul' },
      },
    )

    const noulWithCriteria: JudgmentQuestion = {
      criteria: { false: 'Not relevant.', true: 'Relevant.' },
      instructions: 'Check relevance with criteria.',
      statePaths: ['item'],
      type: 'noul',
    }
    assert.deepEqual(
      classifierQuestionSnapshot('q_noul_criteria', noulWithCriteria),
      {
        id: 'q_noul_criteria',
        instructions: 'Check relevance with criteria.',
        statePaths: ['item'],
        answerSpace: {
          criteria: { false: 'Not relevant.', true: 'Relevant.' },
          kind: 'noul',
        },
      },
    )

    const scoreQuestion: JudgmentQuestion = {
      instructions: 'Score severity.',
      levels: [
        { label: 'low', score: 0, situation: 'Minor issue.' },
        { label: 'high', score: 1, situation: 'Severe issue.' },
      ],
      statePaths: ['finding'],
      type: 'score',
    }
    assert.deepEqual(classifierQuestionSnapshot('q_score', scoreQuestion), {
      id: 'q_score',
      instructions: 'Score severity.',
      statePaths: ['finding'],
      answerSpace: {
        kind: 'score',
        levels: [
          { label: 'low', score: 0, situation: 'Minor issue.' },
          { label: 'high', score: 1, situation: 'Severe issue.' },
        ],
      },
    })
  })

  it('snapshots choice, noul, and score questions for generated answer spaces', () => {
    const choiceQuestion: JudgmentQuestion = {
      criteria: { a: 'Option A.', b: 'Option B.' },
      instructions: 'Pick A or B.',
      statePaths: ['candidate'],
      type: 'choice',
    }
    assert.deepEqual(
      generatedClassifierQuestionSnapshot('g_choice', choiceQuestion, 'v1'),
      {
        id: 'g_choice',
        instructions: 'Pick A or B.',
        statePaths: ['candidate'],
        answerSpace: {
          contractVersion: 'v1',
          criteria: { a: 'Option A.', b: 'Option B.' },
          kind: 'generated',
          primitive: 'choice',
        },
      },
    )

    const noulWithoutCriteria: JudgmentQuestion = {
      instructions: 'Judge boolean.',
      statePaths: ['flag'],
      type: 'noul',
    }
    assert.deepEqual(
      generatedClassifierQuestionSnapshot(
        'g_noul_plain',
        noulWithoutCriteria,
        'v2',
      ),
      {
        id: 'g_noul_plain',
        instructions: 'Judge boolean.',
        statePaths: ['flag'],
        answerSpace: {
          contractVersion: 'v2',
          kind: 'generated',
          primitive: 'noul',
        },
      },
    )

    const noulWithCriteria: JudgmentQuestion = {
      criteria: { false: 'No.', true: 'Yes.' },
      instructions: 'Judge boolean with criteria.',
      statePaths: ['flag'],
      type: 'noul',
    }
    assert.deepEqual(
      generatedClassifierQuestionSnapshot(
        'g_noul_criteria',
        noulWithCriteria,
        'v2',
      ),
      {
        id: 'g_noul_criteria',
        instructions: 'Judge boolean with criteria.',
        statePaths: ['flag'],
        answerSpace: {
          contractVersion: 'v2',
          criteria: { false: 'No.', true: 'Yes.' },
          kind: 'generated',
          primitive: 'noul',
        },
      },
    )

    const scoreQuestion: JudgmentQuestion = {
      instructions: 'Score confidence.',
      levels: [
        { label: 'weak', score: 0, situation: 'Weak signal.' },
        { label: 'strong', score: 1, situation: 'Strong signal.' },
      ],
      statePaths: ['signal'],
      type: 'score',
    }
    assert.deepEqual(
      generatedClassifierQuestionSnapshot('g_score', scoreQuestion, 'v3'),
      {
        id: 'g_score',
        instructions: 'Score confidence.',
        statePaths: ['signal'],
        answerSpace: {
          contractVersion: 'v3',
          kind: 'generated',
          levels: [
            { label: 'weak', score: 0, situation: 'Weak signal.' },
            { label: 'strong', score: 1, situation: 'Strong signal.' },
          ],
          primitive: 'score',
        },
      },
    )
  })

  it('rejects non-object question maps, non-object requests, and missing routing harnesses', t => {
    const dir1 = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-mock-1-'))
    const dir2 = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-mock-2-'))
    const dir3 = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-mock-3-'))
    t.after(() => {
      rmSync(dir1, { recursive: true, force: true })
      rmSync(dir2, { recursive: true, force: true })
      rmSync(dir3, { recursive: true, force: true })
    })

    const badQuestionMapResult = runCatalogImportWithMock(
      '../balancer/jev/protocol.mts',
      'export function jevQuestions() { return null }',
      dir1,
    )
    assert.notEqual(badQuestionMapResult.status, 0)
    assert.match(
      badQuestionMapResult.stderr,
      /Classifier snapshot rejected\. Where: consumer questions\./,
    )

    const badRequestResult = runCatalogImportWithMock(
      '../review/jev/request.mts',
      'export function buildReviewRequest() { return "not-an-object" }',
      dir2,
    )
    assert.notEqual(badRequestResult.status, 0)
    assert.match(
      badRequestResult.stderr,
      /Classifier snapshot rejected\. Where: consumer request\./,
    )

    const missingHarnessResult = runCatalogImportWithMock(
      '../balancer/routing/catalog.mts',
      `import * as real from ${JSON.stringify(
        pathToFileURL(
          path.resolve(
            process.cwd(),
            '.vowen/scripts/ai/balancer/routing/catalog.mts',
          ),
        ).href,
      )}
export const ROUTING_MODELS = real.ROUTING_MODELS
export const ROUTING_HARNESSES = []`,
      dir3,
    )
    assert.notEqual(missingHarnessResult.status, 0)
    assert.match(
      missingHarnessResult.stderr,
      /Routing snapshot has no registered harness\./,
    )
  })
})

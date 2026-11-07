import { isDeepStrictEqual } from 'node:util'

import {
  canonicalBenchmarkValue,
  createBenchmarkReceipt,
} from '../eval/receipt.mts'
import { validateClassifierOutcomeEvidence } from './outcomes.mts'
import { classifierRevisionEvidenceValue } from './schema.mts'
import type { BenchmarkReceipt, ClassifierProvenance } from '../eval/types.mts'
import type {
  ClassifierQuestionDefinition,
  ClassifierRegistryEntry,
  ClassifierRevisionEvidence,
  ClassifierRevisionSnapshot,
  ClassifierRevisionVerdict,
} from './types.mts'

function fail(saw: string, wanted: string, fix: string): never {
  throw new Error(
    `Classifier revision rejected. Where: promotion evidence. Saw: ${saw}. Wanted: ${wanted}. Fix: ${fix}.`,
  )
}

function questionsById(
  snapshot: ClassifierRevisionSnapshot,
): ReadonlyMap<string, ClassifierQuestionDefinition> {
  const pairs = snapshot.questions.map(
    question => [question.id, question] as const,
  )
  if (
    pairs.length === 0 ||
    new Set(pairs.map(([id]) => id)).size !== pairs.length
  ) {
    fail(
      'missing or duplicate question identifiers',
      'stable unique question identifiers',
      'correct the revision snapshots',
    )
  }
  return new Map(pairs)
}

function changedQuestionIds(
  baseline: ClassifierRevisionSnapshot,
  candidate: ClassifierRevisionSnapshot,
): string[] {
  const before = questionsById(baseline)
  const after = questionsById(candidate)
  const ids = new Set([...before.keys(), ...after.keys()])
  return [...ids]
    .filter(id => !isDeepStrictEqual(before.get(id), after.get(id)))
    .toSorted()
}

function answerSpaceChanged(
  baseline: ClassifierRevisionSnapshot,
  candidate: ClassifierRevisionSnapshot,
  changed: readonly string[],
): boolean {
  const before = questionsById(baseline)
  const after = questionsById(candidate)
  return changed.some(
    id =>
      !isDeepStrictEqual(
        before.get(id)?.answerSpace,
        after.get(id)?.answerSpace,
      ),
  )
}

function numericVersion(value: string): number {
  return /^\d+$/u.test(value) ? Number(value) : Number.NaN
}

function revisionVersion(value: string): number {
  // Match a bare number or the final v-number segment after an underscore or hyphen.
  const match = /(?:^|[_-])v?(\d+)$/u.exec(value)
  return match === null ? Number.NaN : Number(match[1])
}

function validateQuestionRevision(
  evidence: ClassifierRevisionEvidence,
): string[] {
  const { baseline, candidate } = evidence
  const changed = changedQuestionIds(baseline, candidate)
  if (changed.length === 0 || changed.length > 2) {
    fail(
      String(changed.length),
      'one or two changed questions',
      'isolate the experiment',
    )
  }
  if (
    !isDeepStrictEqual(changed, [...evidence.changedQuestionIds].toSorted())
  ) {
    fail(
      'an inaccurate changed-question list',
      'the exact computed stable identifiers',
      'update changedQuestionIds',
    )
  }
  const changedSpace = answerSpaceChanged(baseline, candidate, changed)
  const beforeVersion = numericVersion(baseline.answerSpaceVersion)
  const afterVersion = numericVersion(candidate.answerSpaceVersion)
  if (
    !Number.isSafeInteger(beforeVersion) ||
    beforeVersion < 1 ||
    !Number.isSafeInteger(afterVersion) ||
    afterVersion < 1
  ) {
    fail(
      'an invalid answer-space version',
      'positive safe integer versions for both revisions',
      'correct both answerSpaceVersion values',
    )
  }
  const beforeQuestionVersion = revisionVersion(baseline.questionRevision)
  const afterQuestionVersion = revisionVersion(candidate.questionRevision)
  if (
    !Number.isSafeInteger(beforeQuestionVersion) ||
    !Number.isSafeInteger(afterQuestionVersion) ||
    afterQuestionVersion <= beforeQuestionVersion
  ) {
    fail(
      'a changed question without a revision increase',
      'a higher numeric candidate question revision',
      'advance questionRevision for the candidate',
    )
  }
  if (changedSpace && afterVersion <= beforeVersion) {
    fail(
      'answer-space drift without a version increase',
      'a higher numeric answer-space version',
      'bump answerSpaceVersion',
    )
  }
  if (
    !changedSpace &&
    candidate.answerSpaceVersion !== baseline.answerSpaceVersion
  ) {
    fail(
      'an answer-space bump without answer-space drift',
      'the existing answer-space version',
      'keep the answer-space version stable',
    )
  }
  return changed
}

function provenanceFor(
  receipt: BenchmarkReceipt,
  snapshot: ClassifierRevisionSnapshot,
): ClassifierProvenance {
  const provenance = receipt.provenance.classifiers.find(
    entry => entry.classifierId === snapshot.benchmarkClassifierId,
  )
  if (provenance === undefined) {
    fail(
      'missing classifier provenance',
      'provenance for both compared revisions',
      'record the complete benchmark document',
    )
  }
  return provenance
}

function snapshotMatchesRegistry(
  evidence: ClassifierRevisionEvidence,
  registryById: ReadonlyMap<string, ClassifierRegistryEntry>,
): boolean {
  const registry = registryById.get(evidence.classifierId)
  if (registry === undefined) {
    return false
  }
  const { baseline, candidate } = evidence
  return (
    baseline.classifierId === evidence.classifierId &&
    candidate.classifierId === evidence.classifierId &&
    candidate.questionRevision === registry.questionRevision &&
    candidate.answerSpaceVersion === registry.answerSpaceVersion &&
    isDeepStrictEqual(
      canonicalBenchmarkValue(candidate.questions),
      canonicalBenchmarkValue(registry.questions),
    )
  )
}

function provenanceMatches(
  evidence: ClassifierRevisionEvidence,
  receipt: BenchmarkReceipt,
  registryById: ReadonlyMap<string, ClassifierRegistryEntry>,
): boolean {
  const registry = registryById.get(evidence.classifierId)
  if (registry === undefined) {
    return false
  }
  return [evidence.baseline, evidence.candidate].every(snapshot => {
    const provenance = provenanceFor(receipt, snapshot)
    return (
      registry.approvedModels.includes(provenance.model) &&
      provenance.provider === 'typesafe' &&
      provenance.requestProfileVersion === registry.requestProfileVersion &&
      provenance.sourceCommit === snapshot.sourceRevision
    )
  })
}

function validateFamilies(evidence: ClassifierRevisionEvidence): Set<string> {
  const caseIds = evidence.recordedBenchmark.cases.map(testCase => testCase.id)
  const mappedIds = evidence.caseFamilies.map(entry => entry.caseId)
  if (
    evidence.caseFamilies.some(
      entry =>
        entry.caseId.trim().length === 0 ||
        entry.familyId.trim().length === 0 ||
        !['development', 'holdout'].includes(entry.partition),
    ) ||
    mappedIds.length !== caseIds.length ||
    new Set(mappedIds).size !== mappedIds.length ||
    caseIds.some(id => !mappedIds.includes(id))
  ) {
    fail(
      'an incomplete or duplicate case-family map',
      'one family for every benchmark case',
      'correct caseFamilies',
    )
  }
  const development = new Set(
    evidence.caseFamilies
      .filter(entry => entry.partition === 'development')
      .map(entry => entry.familyId),
  )
  const holdout = new Set(
    evidence.caseFamilies
      .filter(entry => entry.partition === 'holdout')
      .map(entry => entry.familyId),
  )
  if (
    development.size === 0 ||
    holdout.size === 0 ||
    [...development].some(family => holdout.has(family))
  ) {
    fail(
      'overlapping or empty development and holdout families',
      'two nonempty disjoint family sets',
      'repartition the labeled corpus',
    )
  }
  return new Set(
    evidence.caseFamilies
      .filter(entry => entry.partition === 'holdout')
      .map(entry => entry.caseId),
  )
}

function validateBinding(
  evidence: ClassifierRevisionEvidence,
  receipt: BenchmarkReceipt,
  registryById: ReadonlyMap<string, ClassifierRegistryEntry>,
): void {
  const registry = registryById.get(evidence.classifierId)
  if (registry === undefined) {
    fail(
      'an unknown classifier',
      'a canonical registry identifier',
      'select a registered classifier',
    )
  }
  const { baseline, candidate } = evidence
  if (!snapshotMatchesRegistry(evidence, registryById)) {
    fail(
      'revision metadata that does not match the registry',
      'the canonical candidate revision and answer space',
      'regenerate evidence from the registry',
    )
  }
  if (baseline.evaluationSemantics !== candidate.evaluationSemantics) {
    fail(
      'changed evaluation semantics',
      'identical baseline and candidate semantics',
      'restore a comparable rubric',
    )
  }
  if (baseline.benchmarkClassifierId === candidate.benchmarkClassifierId) {
    fail(
      'one benchmark identity for both revisions',
      'distinct baseline and candidate classifier identities',
      'record both revisions as separate classifiers',
    )
  }
  const classifierIds = new Set(receipt.classifierIds)
  if (
    classifierIds.size !== 2 ||
    !classifierIds.has(baseline.benchmarkClassifierId) ||
    !classifierIds.has(candidate.benchmarkClassifierId)
  ) {
    fail(
      'different or extra comparison classifiers',
      'only the baseline and candidate over one case set',
      'record one interleaved comparison',
    )
  }
  if (!provenanceMatches(evidence, receipt, registryById)) {
    fail(
      'classifier provenance drift',
      'matching model, profile, provider, and source revision',
      'record the benchmark with canonical provenance',
    )
  }
}

export function validateClassifierRevision(
  evidenceValue: unknown,
  registryById: ReadonlyMap<string, ClassifierRegistryEntry>,
): ClassifierRevisionVerdict {
  const evidence = classifierRevisionEvidenceValue(evidenceValue)
  const recomputed = createBenchmarkReceipt(evidence.recordedBenchmark)
  if (
    evidence.receiptDigest !== recomputed.receiptDigest ||
    evidence.receipt.receiptDigest !== recomputed.receiptDigest ||
    !isDeepStrictEqual(
      canonicalBenchmarkValue(evidence.receipt),
      canonicalBenchmarkValue(recomputed),
    ) ||
    evidence.corpusDigest !== recomputed.caseDigest
  ) {
    fail(
      'a forged or stale benchmark receipt',
      'the receipt recomputed from validated ai/eval runs',
      'replace the supplied receipt and digests',
    )
  }
  const changed = validateQuestionRevision(evidence)
  const holdoutIds = validateFamilies(evidence)
  validateBinding(evidence, recomputed, registryById)
  validateClassifierOutcomeEvidence(evidence, recomputed, holdoutIds)
  const registry = registryById.get(evidence.classifierId)!
  return {
    changedQuestionIds: changed,
    classifierId: evidence.classifierId,
    receiptDigest: recomputed.receiptDigest,
    rolloutMode: registry.rolloutMode,
    status: 'approved',
  }
}

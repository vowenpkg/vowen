import { createChoiceQuestion } from '../ai/typed-judgment/questions.mts'
import type { CommentEvidence } from './context.mts'
import type { CommentUnit } from './types.mts'

export const COMMENT_ACCURACY_CRITERIA = {
  contradicted: 'The supplied code contradicts a checkable comment claim.',
  insufficient_context:
    'The supplied state is insufficient for an accuracy judgment.',
  not_checkable: 'The comment makes no checkable claim.',
  supported: 'The supplied code supports the checkable comment claim.',
}

export const COMMENT_CONTEXT_CRITERIA = {
  insufficient:
    'The supplied evidence cannot support an accuracy classification.',
  sufficient: 'The supplied evidence can support an accuracy classification.',
}

export const COMMENT_USEFULNESS_CRITERIA = {
  adds_context: 'The comment adds a reason, constraint, unit, or invariant.',
  required_metadata: 'The comment carries required metadata or a directive.',
  restates_code: 'The comment mostly restates obvious local behavior.',
  uncertain: 'The bounded state does not support a usefulness classification.',
}

const EVIDENCE_CRITERIA = {
  insufficient_context:
    'The supplied region lacks enough context for this judgment.',
  no: 'The supplied region does not directly support the suspected contradiction.',
  yes: 'The supplied region directly supports the suspected contradiction.',
}

export const COMMENT_REVIEW_REVISION = 'vowen_comment_review_v1'

export function commentQuestions(
  unit: CommentUnit,
  evidence: readonly CommentEvidence[],
) {
  return {
    __proto__: null,
    profile: 'explicit-v1' as const,
    provenance: 'explicit' as const,
    questions: {
      accuracy: createChoiceQuestion(
        'Classify the checkable claim in state.comment against state.evidence.',
        COMMENT_ACCURACY_CRITERIA,
        { statePaths: ['comment', 'evidence'] },
      ),
      context: createChoiceQuestion(
        'Classify whether state.evidence is sufficient for the comment accuracy judgment.',
        COMMENT_CONTEXT_CRITERIA,
        { statePaths: ['evidence'] },
      ),
      usefulness: createChoiceQuestion(
        'Classify the usefulness of state.comment against state.evidence.',
        COMMENT_USEFULNESS_CRITERIA,
        { statePaths: ['comment', 'evidence'] },
      ),
    },
    revision: COMMENT_REVIEW_REVISION,
    state: { comment: unit.text, evidence },
  }
}

export function commentEvidenceQuestions(evidence: readonly CommentEvidence[]) {
  return {
    __proto__: null,
    profile: 'explicit-v1' as const,
    provenance: 'explicit' as const,
    questions: Object.fromEntries(
      evidence.map((item, index) => [
        commentEvidenceQuestionKey(index),
        createChoiceQuestion(
          `Classify whether state.evidence.${String(index)} (${item.id}) supports the suspected contradiction.`,
          EVIDENCE_CRITERIA,
          { statePaths: [`evidence.${String(index)}`] },
        ),
      ]),
    ),
    revision: 'vowen_comment_evidence_v1',
    state: { evidence },
  }
}

export function commentEvidenceQuestionKey(index: number): string {
  return `evidence_${String(index)}`
}

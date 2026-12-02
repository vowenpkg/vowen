import { definePolicyRules } from '../define.mts'

export const EVIDENCE_RULES = definePolicyRules(
  {
    family: 'Evidence and truthful reporting',
    surfaces: [
      'agent-progress',
      'agent-status',
      'agent-final',
      'detailed-answer',
      'external-message',
      'integration-audit',
      'repository-audit',
    ],
    exclusions: [
      'content without factual completion, testing, publication, or recommendation claims',
    ],
    subject: 'integration',
    evaluator: 'evidence.mts + review.mts',
    owner: 'evidence',
    testSuite: 'test/repo/unit/prose/evidence.test.mts',
  },
  [
    [
      'EV-01',
      'Support completion, testing, and publication claims with evidence.',
      ['F'],
      ['deterministic', 'review'],
      'Fail published based only on a build receipt; require publication evidence.',
      [
        'bind completion claims to evidence',
        'bind testing claims to evidence',
        'bind publication claims to evidence',
      ],
    ],
    [
      'EV-02',
      'Match evidence to the revision, artifact, scope, and observation time.',
      ['F'],
      ['deterministic', 'review'],
      'Fail CI from a different SHA; accept an applicable exact-revision receipt.',
      [
        'match evidence revision',
        'match evidence artifact',
        'match evidence scope',
        'match evidence observation time',
      ],
    ],
    [
      'EV-03',
      'Read published state before a release claim or transition.',
      ['F'],
      ['deterministic', 'review'],
      "Fail a version inferred from memory; reuse the release pipeline's verified registry state.",
      [
        'read published state',
        'bind a release claim to verified registry state',
      ],
    ],
    [
      'EV-04',
      'Disclose material skipped, mocked, partial, or failed validation.',
      ['F'],
      ['deterministic', 'review'],
      'Fail describing a fake executable as live-model testing; state the test scope.',
      [
        'disclose skipped validation',
        'disclose mocked validation',
        'disclose partial validation',
        'disclose failed validation',
      ],
    ],
    [
      'EV-05',
      'Distinguish observations, assumptions, inferences, and recommendations.',
      ['F'],
      ['review'],
      'Fail an unattributed peer estimate presented as measurement; verify or attribute it.',
      [
        'identify observations',
        'identify assumptions',
        'identify inferences',
        'identify recommendations',
        'verify or attribute peer estimates',
      ],
    ],
    [
      'EV-06',
      'State material limitations and scope any completeness claim.',
      ['F'],
      ['review'],
      'Fail calling four regex checks full compliance; name the actual assessed scope.',
      ['state material limitations', 'scope completeness claims'],
    ],
  ],
)

import { definePolicyRules } from '../define.mts'

export const GOVERNANCE_RULES = definePolicyRules(
  {
    family: 'Enforcement assurance',
    surfaces: ['policy-audit', 'integration-audit', 'repository-audit'],
    exclusions: [],
    subject: 'policy',
    evaluator:
      'policy.mts + receipt.mts + fix.mts + policy/wiring/parity checks',
    owner: 'governance',
    testSuite: 'test/repo/unit/prose/policy/governance.test.mts',
  },
  [
    [
      'GV-01',
      'Register every adopted rule with source, scope, evaluator, and owner.',
      ['F'],
      ['deterministic'],
      'Fail a prose-only rule; require a complete descriptor.',
      [
        'register every adopted rule',
        'name each source',
        'name each scope',
        'name each evaluator',
        'name each owner',
      ],
    ],
    [
      'GV-02',
      'Record an explicit result for every applicable rule.',
      ['F'],
      ['deterministic'],
      'Fail an audit that omits semantic rows; unresolved rows make it incomplete.',
      [
        'record every applicable rule result',
        'include semantic rows',
        'treat unresolved rows as incomplete',
      ],
    ],
    [
      'GV-03',
      'Keep one catalog and detector implementation per concern.',
      ['F'],
      ['deterministic', 'review'],
      'Fail divergent word lists; require shared detectors and policy IDs.',
      [
        'keep one catalog per concern',
        'keep one detector implementation per concern',
        'bind detectors to policy IDs',
      ],
    ],
    [
      'GV-04',
      'Execute violating, valid, and exception tests for every rule.',
      ['F'],
      ['deterministic'],
      'Fail a test that checks only rule-ID presence; require observed behavior.',
      [
        'execute a violating fixture',
        'execute a valid fixture',
        'execute an exception fixture',
        'assert observed behavior',
      ],
    ],
    [
      'GV-05',
      'Verify generated and installed artifacts as well as source.',
      ['F'],
      ['deterministic'],
      'Fail a stale bundle; check policy digests and behavioral canaries.',
      [
        'verify source',
        'verify generated artifacts',
        'verify installed artifacts',
        'check policy digests',
        'run behavioral canaries',
      ],
    ],
    [
      'GV-06',
      "Declare and prove each host's actual enforcement boundary.",
      ['F'],
      ['deterministic', 'review'],
      'Fail counting a logged warning as a veto; report the actual capability.',
      [
        'declare each host boundary',
        'prove each host boundary',
        'distinguish warnings from vetoes',
      ],
    ],
    [
      'GV-07',
      'Bind receipts to every decision input and protect private information.',
      ['F'],
      ['deterministic', 'review'],
      'Invalidate identical-text results after evidence/profile changes; reject untrusted receipts and redact secrets.',
      [
        'bind every decision input',
        'invalidate changed-input receipts',
        'reject untrusted receipts',
        'exclude private information',
      ],
    ],
    [
      'GV-08',
      'Make fixes transactional, safe, and idempotent.',
      ['F'],
      ['deterministic'],
      'Fail a changed version or negation; verify protected bytes and a stable second run.',
      [
        'apply fixes transactionally',
        'preserve protected bytes',
        'preserve meaning',
        'produce an idempotent second run',
      ],
    ],
  ],
)

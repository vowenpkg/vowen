import { definePolicyRules } from '../define.mts'

export const SCOPE_RULES = definePolicyRules(
  {
    family: 'Scope and sources',
    surfaces: [
      'agent-progress',
      'agent-status',
      'agent-final',
      'detailed-answer',
      'documentation',
      'external-message',
      'cli-text',
      'policy-audit',
      'integration-audit',
      'repository-audit',
    ],
    exclusions: [],
    subject: 'policy',
    evaluator: 'profiles.mts + document.mts + policy.mts',
    owner: 'policy',
    testSuite: 'test/repo/unit/prose/policy/scope.test.mts',
  },
  [
    [
      'SC-01',
      'Select profiles from trusted task and destination metadata.',
      ['F'],
      ['deterministic'],
      'Reject a draft-selected exemption; accept a trusted detailed-answer request.',
      [
        'select profile from trusted metadata',
        'reject draft-selected exemptions',
      ],
    ],
    [
      'SC-02',
      'Preserve exact code, identifiers, URLs, quotations, and legal text.',
      ['G-code', 'F'],
      ['deterministic', 'review'],
      'Fail a rewritten version inside a quotation; preserve its bytes.',
      [
        'preserve code',
        'preserve identifiers',
        'preserve URLs',
        'preserve quotations',
        'preserve legal text',
      ],
    ],
    [
      'SC-03',
      'Scope generated and vendored content by provenance.',
      ['F'],
      ['deterministic'],
      'Reject skipping an entire mixed document; evaluate its authored regions.',
      [
        'classify content by provenance',
        'evaluate authored regions in mixed documents',
      ],
    ],
    [
      'SC-04',
      'Preserve explicit user requirements and higher-priority instructions.',
      ['F'],
      ['deterministic', 'review'],
      'Fail truncation of a requested complete inventory; allow the requested detail.',
      [
        'preserve explicit user requirements',
        'preserve higher-priority instructions',
      ],
    ],
    [
      'SC-05',
      'Report unsupported syntax, parse failure, and unavailable inputs.',
      ['F'],
      ['deterministic'],
      'Unknown MDX cannot become a clean scan; affected rules become not-checked.',
      [
        'report unsupported syntax',
        'report parse failure',
        'report unavailable inputs',
        'mark affected rules not-checked',
      ],
    ],
    [
      'SC-06',
      'Distinguish adopted source rules from Vowen additions.',
      ['G-scope', 'STE', 'F'],
      ['deterministic'],
      'Fail a Vowen preference labelled STE law; require accurate provenance.',
      [
        'identify adopted source rules',
        'identify Vowen additions',
        'report provenance accurately',
      ],
    ],
  ],
)

import {
  definePolicyRules,
  DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION,
} from '../define.mts'

export const STRUCTURE_RULES = definePolicyRules(
  {
    family: 'Structure and formatting',
    surfaces: [
      'agent-final',
      'detailed-answer',
      'documentation',
      'external-message',
      'cli-text',
    ],
    exclusions: [
      'short replies do not require headings',
      'protected spans retain their exact bytes',
    ],
    subject: 'content',
    evaluator: 'rules/structure.mts + review.mts',
    owner: 'structure',
    testSuite: 'test/repo/unit/prose/rules/structure.test.mts',
  },
  [
    [
      'ST-01',
      'Use descriptive headings and a valid hierarchy where needed.',
      ['G-headings'],
      ['deterministic', 'review'],
      'Flag skipped document levels; allow a short reply without headings.',
      [
        'require descriptive headings when used',
        'validate heading hierarchy',
        'allow short replies without headings',
      ],
    ],
    [
      'ST-02',
      'Keep paragraphs focused and readable.',
      ['G-access', 'STE'],
      ['heuristic', 'review'],
      'Flag unrelated dense content; use a six-sentence target without breaking logical connections.',
      [
        'detect unrelated paragraph content',
        'apply the paragraph sentence target',
        'preserve logical connections',
      ],
    ],
    [
      'ST-03',
      'Number ordered multi-step procedures.',
      ['G-procedures'],
      ['deterministic', 'review'],
      'Flag an obscured sequence; identify required and optional steps.',
      [
        'number ordered procedures',
        'identify required steps',
        'identify optional steps',
      ],
    ],
    [
      'ST-04',
      'Use parallel list structure and avoid unnecessary nesting.',
      ['G-lists'],
      ['deterministic', 'heuristic', 'review'],
      'Flag incoherent nested items; allow complete requested inventories.',
      [
        'require parallel list structure',
        'detect unnecessary nesting',
        'allow complete requested inventories',
      ],
    ],
    [
      'ST-05',
      'Use useful comparison tables with clear labels.',
      ['G-tables'],
      ['deterministic', 'review'],
      'Fail ambiguous column labels; do not force every short list into a table.',
      ['require clear table labels', 'use tables only for useful comparisons'],
    ],
    [
      'ST-06',
      'Use descriptive links and resolvable local references.',
      ['G-links'],
      ['deterministic', 'review'],
      'Flag click here without context; check local links without mandatory network access.',
      [
        'require descriptive link text',
        'resolve local references',
        'avoid mandatory network access',
      ],
    ],
    [
      'ST-07',
      'Use only destination-supported markup.',
      ['G-code', 'F'],
      ['deterministic'],
      'Fail unsupported HTML details markup; accept destination-appropriate prose.',
      ['identify destination capabilities', 'reject unsupported markup'],
    ],
    [
      'ST-08',
      'Use consistent punctuation and emphasis without altering protected text.',
      ['F'],
      ['deterministic', 'review'],
      'Preserve an em dash in quoted code; assess authored prose through the Vowen rule.',
      [
        'check authored punctuation',
        'check authored emphasis',
        'preserve protected text',
      ],
      DETERMINISTIC_PROSE_PARTIAL_IMPLEMENTATION,
    ],
  ],
)

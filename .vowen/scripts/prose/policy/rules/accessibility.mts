import { definePolicyRules } from '../define.mts'

export const ACCESSIBILITY_RULES = definePolicyRules(
  {
    family: 'Accessible communication',
    surfaces: [
      'detailed-answer',
      'documentation',
      'external-message',
      'cli-text',
    ],
    exclusions: [
      'plain text has no rendered navigation or keyboard surface',
      'decorative images require an explicit classification',
    ],
    subject: 'content',
    evaluator: 'rules/structure.mts + review.mts',
    owner: 'accessibility',
    testSuite: 'test/repo/unit/prose/rules/accessibility.test.mts',
  },
  [
    [
      'AC-01',
      'Provide alternatives for meaningful images.',
      ['G-access'],
      ['deterministic', 'review'],
      'Fail a missing alternative; review its adequacy and decorative-image classification.',
      [
        'identify meaningful images',
        'require an alternative',
        'review alternative adequacy',
        'classify decorative images',
      ],
    ],
    [
      'AC-02',
      'Make labels and navigation meaningful outside visual context.',
      ['G-access', 'G-links'],
      ['deterministic', 'review'],
      'Flag the unlabeled blue icon; accept the actual accessible label.',
      [
        'require meaningful labels',
        'require meaningful navigation outside visual context',
      ],
    ],
    [
      'AC-03',
      'Do not convey essential state only by color, position, or symbol.',
      ['G-access'],
      ['heuristic', 'review'],
      'Flag color-only success; provide equivalent text.',
      ['detect state conveyed only visually', 'require equivalent text'],
    ],
    [
      'AC-04',
      'Explain unfamiliar abbreviations at first useful mention.',
      ['G-global', 'F'],
      ['deterministic', 'review'],
      'Flag a new unexplained acronym; allow established audience terminology.',
      [
        'identify unfamiliar abbreviations',
        'require expansion at first useful mention',
        'allow established audience terminology',
      ],
    ],
    [
      'AC-05',
      'Verify applicable rendered reading order and keyboard access.',
      ['G-access'],
      ['deterministic', 'review'],
      'Missing required rendered evidence remains review-required; plain text may be not-applicable.',
      [
        'verify rendered reading order when applicable',
        'verify keyboard access when applicable',
        'require rendered evidence',
        'allow plain-text non-applicability',
      ],
    ],
    [
      'AC-06',
      'Use inclusive language without assumptions about the reader.',
      ['G-global', 'G-pronouns', 'F'],
      ['deterministic', 'review'],
      'Flag an inferred reader trait; preserve a genuine quotation with context.',
      [
        'detect assumptions about the reader',
        'use inclusive language',
        'preserve genuine quotations with context',
      ],
    ],
  ],
)

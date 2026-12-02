export type ReviewCheckCriticality = 'critical' | 'high' | 'normal'

export interface ReviewCheck {
  readonly corroboration: readonly string[]
  readonly criticality: ReviewCheckCriticality
  readonly description: string
  readonly key: string
  readonly negative: string
  readonly positive: string
}

export const JEV_REVIEW_CATALOG_VERSION = '1'

export const JEV_REVIEW_CHECKS: readonly ReviewCheck[] = [
  [
    'hardcoded-credential',
    'critical',
    'Introduces a credential or secret',
    ['secret-scan'],
  ],
  [
    'injection-risk',
    'critical',
    'Introduces command, query, or prompt injection risk',
    ['security-scan'],
  ],
  [
    'authentication-change',
    'high',
    'Changes authentication or authorization behavior',
    ['changed-paths'],
  ],
  ['weakens-tests', 'high', 'Reduces meaningful test strength', ['test-diff']],
  ['adds-tests', 'normal', 'Adds meaningful tests', ['test-diff']],
  ['deletes-tests', 'high', 'Deletes meaningful tests', ['test-diff']],
  [
    'breaks-public-api',
    'critical',
    'Breaks an existing public API',
    ['api-diff'],
  ],
  [
    'data-migration',
    'high',
    'Introduces a data or schema migration',
    ['migration-scan'],
  ],
  ['debug-residue', 'normal', 'Leaves debug-only behavior', ['lint']],
  [
    'documentation-only',
    'normal',
    'Changes documentation only',
    ['changed-paths'],
  ],
  [
    'description-matches',
    'normal',
    'The description matches the bounded change',
    ['description'],
  ],
  [
    'large-blast-radius',
    'high',
    'The change has a large blast radius',
    ['changed-paths'],
  ],
  [
    'high-review-effort',
    'normal',
    'The change needs substantial reviewer effort',
    ['diff-size'],
  ],
  ['generated-files', 'normal', 'Changes generated files', ['generated-scan']],
  [
    'dependency-policy',
    'high',
    'Changes dependency policy or trust boundaries',
    ['dependency-scan'],
  ],
  [
    'merge-ready',
    'normal',
    'The bounded change appears ready to merge',
    ['deterministic-gates'],
  ],
].map(([key, criticality, description, corroboration]) => ({
  __proto__: null,
  corroboration,
  criticality,
  description,
  key,
  negative: `The change does not ${String(description).toLowerCase()}`,
  positive: `The change ${String(description).toLowerCase()}`,
})) as readonly ReviewCheck[]

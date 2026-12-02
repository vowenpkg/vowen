export const CHECK_DOMAIN = 'check'

export const CHECK_PRESETS = Object.freeze({
  'ast-grep': Object.freeze({
    checks: Object.freeze(['ast-grep-config-is-valid']),
    description: 'ast-grep configuration, rule, and rule-test validation',
    domain: CHECK_DOMAIN,
    id: 'check/ast-grep',
    packages: Object.freeze(['@vowen/check']),
  }),
  ci: Object.freeze({
    checks: Object.freeze([
      'coverage-thresholds-are-ratcheted',
      'workflow-actions-are-locked',
      'workflow-token-is-read-only',
    ]),
    description:
      'CI invariant checks: workflow locks, tokens, and coverage thresholds',
    domain: CHECK_DOMAIN,
    id: 'check/ci',
    packages: Object.freeze(['@vowen/check']),
  }),
  recommended: Object.freeze({
    checks: Object.freeze([
      'check-names',
      'paths-follow-source-domains',
      'vowen-config-matches-schema',
    ]),
    description: 'Default Vowen repository invariant checks',
    domain: CHECK_DOMAIN,
    id: 'check/recommended',
    packages: Object.freeze(['@vowen/check']),
  }),
})

export function listCheckPresets() {
  return Object.values(CHECK_PRESETS)
}

export function getCheckPreset(name) {
  return Object.hasOwn(CHECK_PRESETS, name) ? CHECK_PRESETS[name] : undefined
}

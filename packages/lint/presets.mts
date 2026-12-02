export const LINT_DOMAIN = 'lint'

export const LINT_PRESETS = Object.freeze({
  'ast-grep': Object.freeze({
    configs: Object.freeze(['sgconfig.yml']),
    description: 'Structural AST linting and codemod rules with ast-grep (sg)',
    domain: LINT_DOMAIN,
    id: 'lint/ast-grep',
    packages: Object.freeze(['@vowen/lint']),
    plugins: Object.freeze(['ast-grep-rules']),
  }),
  recommended: Object.freeze({
    configs: Object.freeze(['oxlintrc.json']),
    description:
      'Default Vowen linting: Oxlint plugin rules and Markdownlint rules',
    domain: LINT_DOMAIN,
    id: 'lint/recommended',
    packages: Object.freeze(['@vowen/lint']),
    plugins: Object.freeze(['markdownlint-rules', 'oxlint-plugin']),
  }),
  strict: Object.freeze({
    configs: Object.freeze([
      'clang-tidy',
      'clippy.toml',
      'golangci.yml',
      'oxlintrc.json',
    ]),
    description:
      'Multi-ecosystem strict linting across JS/TS, Rust, Go, and C++',
    domain: LINT_DOMAIN,
    id: 'lint/strict',
    packages: Object.freeze(['@vowen/lint']),
    plugins: Object.freeze(['markdownlint-rules', 'oxlint-plugin']),
  }),
})

export function listLintPresets() {
  return Object.values(LINT_PRESETS)
}

export function getLintPreset(name) {
  return Object.hasOwn(LINT_PRESETS, name) ? LINT_PRESETS[name] : undefined
}

import { advisoryStep, exclusiveStep, run } from './steps.mts'
import type { CheckStep } from './steps.mts'

export type CheckCategory = 'coverage' | 'deps' | 'hooks' | 'quality' | 'types'

export function parseCheckCategory(
  args: readonly string[],
): CheckCategory | undefined {
  const selections = args.filter(arg => arg.startsWith('--category='))
  if (selections.length === 0) {
    return undefined
  }
  const value = selections[0]?.slice('--category='.length)
  if (
    selections.length !== 1 ||
    (value !== 'coverage' &&
      value !== 'deps' &&
      value !== 'hooks' &&
      value !== 'quality' &&
      value !== 'types')
  ) {
    throw new Error(
      'Invalid check category. Where: --category. Wanted: coverage, deps, hooks, quality, or types. Fix: select one supported category.',
    )
  }
  return value
}

export function buildTypeCheckSteps(): CheckStep[] {
  return [exclusiveStep(['scripts/vowen/type.mts'], { runner: run })]
}

export function buildDependencyCheckSteps(): CheckStep[] {
  return [
    () => run('node', ['scripts/vowen/check/workspace-installation.mts']),
    () => run('node', ['scripts/vowen/check/vowen-soak-exclude-parity.mts']),
    () => run('node', ['scripts/vowen/check/stable-aliases-match-base.mts']),
    () =>
      run('node', ['scripts/vowen/check/vowen-pins-are-never-lowered.mts']),
    () =>
      run('node', [
        'scripts/vowen/check/baseline-catalog-deps-are-covered.mts',
      ]),
    () => run('node', ['scripts/vowen/check/static-imports-are-declared.mts']),
    () => run('node', ['scripts/vowen/check/dedup-patches-are-justified.mts']),
    () => run('node', ['scripts/vowen/check/dependencies-are-deduped.mts']),
    () =>
      run('node', [
        'scripts/vowen/check/dependency-specs-are-registry-or-workspace.mts',
      ]),
    () => run('node', ['scripts/vowen/check/external-tools-are-sorted.mts']),
    () => run('node', ['scripts/vowen/check/uv-lockfiles-are-current.mts']),
    () =>
      run('node', ['scripts/vowen/check/skillspector-pin-is-consistent.mts']),
    () => run('node', ['scripts/vowen/check/vite-is-rolldown-native.mts']),
  ]
}

export function buildHookCheckSteps(): CheckStep[] {
  const commands = [
    ['scripts/vowen/setup/hook-snapshot.mts', '--no-wire'],
    ['scripts/vowen/check/hook-snapshot-is-wired.mts'],
    ['scripts/vowen/check/hook-bundle-build-is-clean.mts'],
    ['scripts/vowen/check/hook-registry-is-current.mts'],
    ['scripts/vowen/check/dispatch-table-is-current.mts'],
    ['scripts/vowen/check/dispatch-artifacts-are-rebuilt.mts'],
    ['scripts/vowen/check/dispatch-matchers-cover-hook-tools.mts'],
  ]
  return commands.map(args => exclusiveStep(args, { runner: run }))
}

export function buildCoverageCheckSteps(): CheckStep[] {
  const commands = [
    'scripts/vowen/check/coverage-lanes-are-wired.mts',
    'scripts/vowen/check/coverage-thresholds-are-ratcheted.mts',
    'scripts/vowen/check/added-statements-are-covered.mts',
    'scripts/vowen/check/coverage-config-is-consolidated.mts',
    'scripts/vowen/check/coverage-badge-is-current.mts',
    'scripts/vowen/check/coverage-exclusions-are-documented.mts',
  ]
  return commands.map(scriptPath => advisoryStep([scriptPath]))
}

export function buildQualityCheckSteps(): CheckStep[] {
  const commands = [
    ['scripts/vowen/check/long-doc-sections-are-folded.mts'],
    ['scripts/vowen/check/source-module-names-are-domain-nouns.mts'],
    ['scripts/vowen/check/shared-modules-are-named-util.mts'],
    ['scripts/vowen/check/doc-references-resolve.mts'],
    ['scripts/vowen/check/pnpm-run-citations-resolve.mts'],
    ['scripts/vowen/check/docs-file-references-resolve.mts'],
    ['scripts/vowen/check/skill-delegations-resolve.mts'],
    ['scripts/vowen/check/mcp-client-configs-are-current.mts'],
    ['scripts/vowen/check/thin-untracks-are-recoverable.mts', '--quiet'],
    ['scripts/vowen/gen/llms-txt.mts', '--check', '--quiet'],
    ['scripts/vowen/check/tests-are-mirror-named.mts', '--strict', '--quiet'],
    ['scripts/vowen/check/agent/md/fits-the-project-doc-budget.mts'],
    ['scripts/vowen/check/options-objects-are-last.mts'],
  ]
  return commands.map(advisoryStep)
}

export function buildCategorySteps(category: CheckCategory): CheckStep[] {
  switch (category) {
    case 'coverage':
      return buildCoverageCheckSteps()
    case 'deps':
      return buildDependencyCheckSteps()
    case 'hooks':
      return buildHookCheckSteps()
    case 'quality':
      return buildQualityCheckSteps()
    case 'types':
      return buildTypeCheckSteps()
  }
}

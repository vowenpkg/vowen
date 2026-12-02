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
  return [exclusiveStep(['.vowen/scripts/type.mts'], { runner: run })]
}

export function buildDependencyCheckSteps(): CheckStep[] {
  return [
    () => run('node', ['.vowen/scripts/check/workspace-installation.mts']),
    () => run('node', ['.vowen/scripts/check/vowen-soak-exclude-parity.mts']),
    () =>
      run('node', ['.vowen/scripts/check/vowen-pins-are-never-lowered.mts']),
    () =>
      run('node', [
        '.vowen/scripts/check/baseline-catalog-deps-are-covered.mts',
      ]),
    () => run('node', ['.vowen/scripts/check/static-imports-are-declared.mts']),
    () => run('node', ['.vowen/scripts/check/dedup-patches-are-justified.mts']),
    () => run('node', ['.vowen/scripts/check/dependencies-are-deduped.mts']),
    () =>
      run('node', [
        '.vowen/scripts/check/dependency-specs-are-registry-or-workspace.mts',
      ]),
    () => run('node', ['.vowen/scripts/check/external-tools-are-sorted.mts']),
    () => run('node', ['.vowen/scripts/check/uv-lockfiles-are-current.mts']),
    () =>
      run('node', ['.vowen/scripts/check/skillspector-pin-is-consistent.mts']),
    () => run('node', ['.vowen/scripts/check/vite-is-rolldown-native.mts']),
  ]
}

export function buildHookCheckSteps(): CheckStep[] {
  const commands = [
    ['.vowen/scripts/setup/hook-snapshot.mts', '--no-wire'],
    ['.vowen/scripts/check/hook-snapshot-is-wired.mts'],
    ['.vowen/scripts/check/hook-bundle-build-is-clean.mts'],
    ['.vowen/scripts/check/hook-registry-is-current.mts'],
    ['.vowen/scripts/check/dispatch-table-is-current.mts'],
    ['.vowen/scripts/check/dispatch-artifacts-are-rebuilt.mts'],
    ['.vowen/scripts/check/dispatch-matchers-cover-hook-tools.mts'],
  ]
  return commands.map(args => exclusiveStep(args, { runner: run }))
}

export function buildCoverageCheckSteps(): CheckStep[] {
  const commands = [
    '.vowen/scripts/check/coverage-lanes-are-wired.mts',
    '.vowen/scripts/check/coverage-thresholds-are-ratcheted.mts',
    '.vowen/scripts/check/added-statements-are-covered.mts',
    '.vowen/scripts/check/coverage-config-is-consolidated.mts',
    '.vowen/scripts/check/coverage-badge-is-current.mts',
    '.vowen/scripts/check/coverage-exclusions-are-documented.mts',
  ]
  return commands.map(scriptPath => advisoryStep([scriptPath]))
}

export function buildQualityCheckSteps(): CheckStep[] {
  const commands = [
    ['.vowen/scripts/check/long-doc-sections-are-folded.mts'],
    ['.vowen/scripts/check/source-module-names-are-domain-nouns.mts'],
    ['.vowen/scripts/check/shared-modules-are-named-util.mts'],
    ['.vowen/scripts/check/doc-references-resolve.mts'],
    ['.vowen/scripts/check/pnpm-run-citations-resolve.mts'],
    ['.vowen/scripts/check/docs-file-references-resolve.mts'],
    ['.vowen/scripts/check/skill-delegations-resolve.mts'],
    ['.vowen/scripts/check/mcp-client-configs-are-current.mts'],
    ['.vowen/scripts/check/thin-untracks-are-recoverable.mts', '--quiet'],
    ['.vowen/scripts/gen/llms-txt.mts', '--check', '--quiet'],
    ['.vowen/scripts/check/tests-are-mirror-named.mts', '--strict', '--quiet'],
    ['.vowen/scripts/check/agent/md/fits-the-project-doc-budget.mts'],
    ['.vowen/scripts/check/options-objects-are-last.mts'],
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

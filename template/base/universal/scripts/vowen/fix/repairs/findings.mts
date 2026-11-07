import { scanRepo as scanReportPaths } from '../../check/report-paths-are-helper-built.mts'
import { collectViolations } from '../../check/options-objects-are-last.mts'
import { scanTestMirrors } from '../../check/tests-are-mirror-named.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { scanRepo as scanWin32Portability } from '../../check/source-is-win32-portable.mts'
import type { FixContext, FixMissingHandler } from '../plan.mts'

export interface FixFindingDeps {
  readonly collectOptionsViolations: typeof collectViolations
  readonly scanReportPaths: typeof scanReportPaths
  readonly scanWin32Portability: typeof scanWin32Portability
  readonly scanTestMirrors: typeof scanTestMirrors
}

const defaultDeps: FixFindingDeps = {
  collectOptionsViolations: collectViolations,
  scanReportPaths,
  scanTestMirrors,
  scanWin32Portability,
}

export async function collectFixMissingHandlers(
  context: FixContext,
  options: { readonly deps?: FixFindingDeps | undefined } = {},
): Promise<FixMissingHandler[]> {
  const deps = options.deps ?? defaultDeps
  const results = await Promise.all([
    deps.scanReportPaths(context.root),
    Promise.resolve(deps.scanWin32Portability(context.root)),
  ])
  const { 0: report, 1: portability } = results
  const optionFindings = deps.collectOptionsViolations({ root: context.root })
  const testScan = deps.scanTestMirrors(context.root)
  const testViolations = new Set(
    testScan.violations.map(finding => finding.testPath),
  )
  const findings = [
    ...report.findings.map(finding => ({
      __proto__: null,
      checkId: 'report-paths-are-helper-built',
      locations: [`${finding.file}:${finding.line}`],
      reason: 'The report path needs a semantic helper import.',
      suggestedHandler: 'scripts/repo/fix/repairs/report-paths.mts',
    })),
    ...portability.map(finding => ({
      __proto__: null,
      checkId: `source-is-win32-portable:${finding.rule}`,
      locations: [`${finding.file}:${finding.line}`],
      reason: finding.snippet,
      suggestedHandler: 'scripts/repo/fix/repairs/win32-portability.mts',
    })),
    ...optionFindings.violations.map(finding => ({
      __proto__: null,
      checkId: 'options-objects-are-last',
      locations: [finding.relPath],
      reason: finding.detail,
      suggestedHandler: 'scripts/repo/fix/repairs/options-objects.mts',
    })),
    ...optionFindings.staleBaseline.map(stale => ({
      __proto__: null,
      checkId: 'options-objects-are-last:stale-baseline',
      locations: [stale],
      reason: 'The trailing-parameter baseline entry is stale.',
      suggestedHandler: 'scripts/repo/fix/repairs/options-objects.mts',
    })),
    ...deps
      .scanTestMirrors(context.root, { enforcePaths: true })
      .paths.filter(
        path =>
          testViolations.has(path.testPath) &&
          path.kind !== 'conforming' &&
          !(
            path.kind === 'move' &&
            path.subjectSources.length === 1 &&
            path.expectedPaths.length === 1
          ),
      )
      .map(path => ({
        __proto__: null,
        checkId: `tests-are-mirror-named:${path.kind}`,
        locations: [path.testPath],
        reason: `${path.reason}: ${path.subjectSources.join(', ') || 'no subject source'}`,
        suggestedHandler: 'scripts/repo/fix/test-paths.mts',
      })),
  ]
  if (context.all || context.repoOnly) {
    return findings
  }
  const selected = new Set(context.files.map(normalizePath))
  return findings.filter(finding =>
    finding.locations.some(location =>
      selected.has(normalizePath(location).split(/[:#]/u)[0]!),
    ),
  )
}

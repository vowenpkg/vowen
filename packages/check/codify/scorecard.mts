#!/usr/bin/env node
/**
 * @file Quantified Code-is-Law impact scorecard generator: aggregates live
 *   compliance, category metrics, auto-fix coverage, V8 bundle proofs, and
 *   `@law-upstream` lifecycle status across JSON, SARIF 2.1.0, and Markdown.
 */

import { checkBundleV8Proof } from './check-bundle-v8-proof.mts'
import type { BundleV8ProofSummary } from './check-bundle-v8-proof.mts'
import { checkRolldownConfig } from './check-rolldown-config.mts'
import { checkLawUpstreamRegistry } from './law-upstream-registry.mts'
import type { RuleViolation } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { toSarifLog } from './sarif.mts'
import type { SarifLog } from './sarif.mts'
import { withRepoFileIndex } from './shared.mts'
import { EXTENDED_SOURCE_INVARIANT_WINS } from './source-invariants-rules-extended.mts'
import { EXTRA_SOURCE_INVARIANT_WINS } from './source-invariants-rules-extra.mts'
import { PASS4_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass4.mts'
import { PASS5_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass5.mts'
import { PASS6_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass6.mts'
import { PASS7_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass7.mts'
import { PASS8_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass8.mts'
import { PASS9_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass9.mts'
import { PASS10_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass10.mts'
import { PASS11_SOURCE_INVARIANT_WINS } from './source-invariants-rules-pass11.mts'
import {
  SOURCE_INVARIANT_RULES,
  checkSourceInvariants,
} from './source-invariants.mts'
import type {
  SourceInvariantCategory,
  SourceInvariantRuleId,
} from './source-invariants.mts'

export interface LawImpactRow {
  readonly id: string
  readonly category: SourceInvariantCategory | 'v8-bundle' | 'upstream'
  readonly passing: boolean
  readonly violations: number
  readonly autoFixable: boolean
  readonly concreteWin: string
}

export interface CategoryScoreSummary {
  readonly category: string
  readonly total: number
  readonly passing: number
  readonly violations: number
  readonly compliancePct: number
}

export interface LawImpactScorecard {
  readonly schemaVersion: 1
  readonly ok: boolean
  readonly totals: {
    readonly totalLaws: number
    readonly passingLaws: number
    readonly failingLaws: number
    readonly totalViolations: number
    readonly compliancePct: number
    readonly autoFixableLaws: number
    readonly scannedSourceFiles: number
    readonly upstreamTrackedLaws: number
  }
  readonly v8BundleProof: {
    readonly ok: boolean
    readonly checkedBundles: number
    readonly latin1Bundles: number
    readonly asciiBundles: number
    readonly keepNamesClean: boolean
    readonly probedTargets: number
    readonly normalizeProtoMapCount: number
    readonly megamorphicIcCount: number
    readonly bundleDeoptCount: number
  }
  readonly byCategory: readonly CategoryScoreSummary[]
  readonly laws: readonly LawImpactRow[]
  readonly violationDetails: readonly RuleViolation[]
}

const SOURCE_INVARIANT_WINS: Readonly<Record<SourceInvariantRuleId, string>> =
  Object.freeze({
    'no-explicit-any':
      'Preserves strict structural type checking across modules',
    'no-inplace-sort':
      'Eliminates caller-visible array mutation bugs via .toSorted()',
    'no-silent-empty-catch':
      'Prevents silent error swallowing in production paths',
    'no-delete-deopt':
      'Prevents V8 hidden-class dictionary-mode deoptimizations',
    'no-throw-literal':
      'Preserves full Error stack traces across call boundaries',
    'no-var-declaration': 'Prevents function-scoped hoisting bugs',
    'no-eslint-disable': 'Keeps lint suppressions aligned with oxlint rules',
    'no-extensionless-relative-import':
      'Guarantees native Node ESM resolution without bundler shims',
    'no-cjs-globals-in-mts':
      'Prevents ReferenceError crashes in native ESM modules',
    'no-deprecated-new-buffer':
      'Eliminates uninitialized memory exposure from Buffer()',
    'no-deprecated-substr': 'Replaces Annex B .substr() with standard .slice()',
    'no-global-isnan-isfinite':
      'Eliminates implicit type coercion in numeric guards',
    'no-process-exit-in-lib':
      'Allows graceful resource cleanup and testable status returns',
    'no-process-chdir': 'Prevents race conditions from global cwd mutation',
    'no-promise-race': 'Prevents leaked timers and unhandled rejections',
    'no-spawn-shell-true':
      'Blocks OS command injection via argument-array spawns',
    'no-hardcoded-tmp-path':
      'Ensures cross-platform temp storage via os.tmpdir()',
    'no-env-mutation-in-source':
      'Prevents cross-test and worker process.env pollution',
    'no-legacy-object-patterns':
      'Uses modern zero-overhead object spread, Object.hasOwn, and Array.from',
    'no-todo-fixme-markers':
      'Prevents untracked workarounds from shipping silently',
    'no-for-in-loop':
      'Avoids prototype-chain walks and slow V8 property enumeration',
    'no-double-type-cast': 'Eliminates unsound type-system bypasses',
    'no-split-join-replace':
      'Eliminates intermediate array allocations via .replaceAll()',
    'no-math-random-temp-path':
      'Prevents predictable temp filename collisions and symlink races',
    'no-foreach-loop':
      'Eliminates closure allocation per call using cached-length indexed loops',
    'no-legacy-escape-unescape': 'Blocks deprecated Annex B encoding helpers',
    'no-buffer-alloc-unsafe':
      'Zero-initializes allocated Buffers to prevent memory leaks',
    'no-inplace-reverse':
      'Eliminates in-place array reversal mutation via .toReversed()',
    'no-inplace-splice':
      'Eliminates mutating array splices via .toSpliced()/.filter()',
    'no-global-parseint-parsefloat':
      'Uses explicit Number.parseInt/parseFloat namespace',
    'no-weak-crypto-hash':
      'Enforces SHA-256+ digests and modern authenticated ciphers',
    'no-async-promise-executor':
      'Prevents swallowed async rejections in Promise constructors',
    'no-boxed-primitive-constructors':
      'Prevents heap-boxed primitive wrappers and ambiguous Array(n)',
    'no-proto-property-access':
      'Prevents prototype pollution and V8 hidden-class deopts',
    'no-deprecated-url-parse':
      'Prevents URL host-confusion bugs via WHATWG new URL()',
    'no-deprecated-fs-rmdir-recursive':
      'Uses current Node fs.rmSync/existsSync APIs',
    'no-deprecated-node-builtins':
      'Removes deprecated punycode/domain/sys imports',
    'no-instanceof-array':
      'Ensures cross-realm array checks via Array.isArray()',
    'no-new-date-gettime':
      'Eliminates throwaway Date allocations via Date.now()',
    'no-redundant-boolean-ternary': 'Simplifies redundant boolean ternaries',
    ...EXTRA_SOURCE_INVARIANT_WINS,
    ...PASS4_SOURCE_INVARIANT_WINS,
    ...PASS5_SOURCE_INVARIANT_WINS,
    ...PASS6_SOURCE_INVARIANT_WINS,
    ...PASS7_SOURCE_INVARIANT_WINS,
    ...PASS8_SOURCE_INVARIANT_WINS,
    ...PASS9_SOURCE_INVARIANT_WINS,
    ...PASS10_SOURCE_INVARIANT_WINS,
    ...PASS11_SOURCE_INVARIANT_WINS,
    ...EXTENDED_SOURCE_INVARIANT_WINS,
  })

function roundPct(passing: number, total: number): number {
  if (total === 0) {
    return 100
  }
  return Number(((passing / total) * 100).toFixed(1))
}

export function buildLawScorecard(
  rootDir = REPO_ROOT,
  options: {
    includeRuntimeProof?: boolean
    v8ProofOverride?: BundleV8ProofSummary
  } = {},
): LawImpactScorecard {
  return withRepoFileIndex(rootDir, () => {
    const sourceInv = checkSourceInvariants(rootDir)
    const rolldown = checkRolldownConfig(rootDir)
    const v8Proof =
      options.v8ProofOverride ??
      checkBundleV8Proof(rootDir, {
        staticOnly: !options.includeRuntimeProof,
      })
    const upstreams = checkLawUpstreamRegistry(rootDir)

    const invCountByRule = new Map<string, number>()
    const violationDetails: RuleViolation[] = []

    for (let i = 0, { length } = sourceInv.violations; i < length; i += 1) {
      const v = sourceInv.violations[i]!
      invCountByRule.set(v.rule, (invCountByRule.get(v.rule) ?? 0) + 1)
      violationDetails.push({
        file: v.file,
        line: v.line,
        rule: `source-invariants/${v.rule}`,
        message: v.message,
      })
    }

    const laws: LawImpactRow[] = []
    for (let i = 0, { length } = SOURCE_INVARIANT_RULES; i < length; i += 1) {
      const rule = SOURCE_INVARIANT_RULES[i]!
      const count = invCountByRule.get(rule.id) ?? 0
      laws.push({
        id: rule.id,
        category: rule.category,
        passing: count === 0,
        violations: count,
        autoFixable: Boolean(rule.autoFixable),
        concreteWin: SOURCE_INVARIANT_WINS[rule.id],
      })
    }

    for (let i = 0, { length } = rolldown.violations; i < length; i += 1) {
      const v = rolldown.violations[i]!
      violationDetails.push({
        file: v.file,
        line: v.line,
        rule: `rolldown/${v.rule}`,
        message: v.message,
      })
    }
    laws.push({
      id: 'rolldown-config-and-filter-hygiene',
      category: 'v8-bundle',
      passing: rolldown.ok,
      violations: rolldown.violations.length,
      autoFixable: false,
      concreteWin:
        'Enforces ASCII Latin-1 output, JSDoc stripping, chunk-scoped V8 compile hints, and fast Rust filter regexes',
    })

    for (let i = 0, { length } = v8Proof.violations; i < length; i += 1) {
      const v = v8Proof.violations[i]!
      violationDetails.push({
        file: v.file,
        line: v.line,
        rule: `v8-bundle-proof/${v.rule}`,
        message: v.message,
      })
    }
    laws.push({
      id: 'v8-bundle-single-byte-and-ic-proof',
      category: 'v8-bundle',
      passing: v8Proof.ok,
      violations: v8Proof.violations.length,
      autoFixable: false,
      concreteWin: `Proves ${v8Proof.latin1Bundles}/${v8Proof.checkedBundles} single-byte Latin-1 bundles, zero __name() helpers, and zero authored V8 map/IC regressions`,
    })

    for (let i = 0, { length } = upstreams.violations; i < length; i += 1) {
      const v = upstreams.violations[i]!
      violationDetails.push({
        file: v.file,
        rule: `law-upstream/${v.rule}`,
        message: v.message,
      })
    }
    laws.push({
      id: 'law-upstream-lifecycle-registry',
      category: 'upstream',
      passing: upstreams.ok,
      violations: upstreams.violations.length,
      autoFixable: false,
      concreteWin: `Tracks ${upstreams.checkedEntries} upstream workaround(s) with repo, issue, and checkedTag metadata for expiry audits`,
    })

    const catMap = new Map<
      string,
      { total: number; passing: number; violations: number }
    >()
    let passingLaws = 0
    let autoFixableLaws = 0
    let totalViolations = 0

    for (let i = 0, { length } = laws; i < length; i += 1) {
      const row = laws[i]!
      if (row.passing) {
        passingLaws += 1
      }
      if (row.autoFixable) {
        autoFixableLaws += 1
      }
      totalViolations += row.violations
      const bucket = catMap.get(row.category) ?? {
        total: 0,
        passing: 0,
        violations: 0,
      }
      bucket.total += 1
      if (row.passing) {
        bucket.passing += 1
      }
      bucket.violations += row.violations
      catMap.set(row.category, bucket)
    }

    const byCategory: CategoryScoreSummary[] = [...catMap.entries()]
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([category, stats]) => ({
        category,
        total: stats.total,
        passing: stats.passing,
        violations: stats.violations,
        compliancePct: roundPct(stats.passing, stats.total),
      }))

    const totalLaws = laws.length
    const failingLaws = totalLaws - passingLaws

    return {
      schemaVersion: 1,
      ok: failingLaws === 0,
      totals: {
        totalLaws,
        passingLaws,
        failingLaws,
        totalViolations,
        compliancePct: roundPct(passingLaws, totalLaws),
        autoFixableLaws,
        scannedSourceFiles: sourceInv.scannedFiles,
        upstreamTrackedLaws: upstreams.checkedEntries,
      },
      v8BundleProof: {
        ok: v8Proof.ok,
        checkedBundles: v8Proof.checkedBundles,
        latin1Bundles: v8Proof.latin1Bundles,
        asciiBundles: v8Proof.asciiBundles,
        keepNamesClean: v8Proof.keepNamesClean,
        probedTargets: v8Proof.probedTargets,
        normalizeProtoMapCount: v8Proof.normalizeProtoMapCount,
        megamorphicIcCount: v8Proof.megamorphicIcCount,
        bundleDeoptCount: v8Proof.bundleDeoptCount,
      },
      byCategory,
      laws,
      violationDetails,
    }
  })
}

export function renderScorecardJson(scorecard: LawImpactScorecard): string {
  return `${JSON.stringify(scorecard, null, 2)}\n`
}

export function scorecardToSarif(scorecard: LawImpactScorecard): SarifLog {
  return toSarifLog(scorecard.violationDetails, 'vowen-law-scorecard')
}

export function renderScorecardMarkdown(scorecard: LawImpactScorecard): string {
  const { totals, v8BundleProof } = scorecard
  const lines: string[] = [
    '# Code-is-Law Impact Scorecard',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Compliance | ${totals.passingLaws}/${totals.totalLaws} (${totals.compliancePct}%) |`,
    `| Total Violations | ${totals.totalViolations} |`,
    `| Scanned Source Files | ${totals.scannedSourceFiles} |`,
    `| Auto-Fixable Laws | ${totals.autoFixableLaws} |`,
    `| Upstream-Tracked Laws | ${totals.upstreamTrackedLaws} |`,
    `| Latin-1 Bundles | ${v8BundleProof.latin1Bundles}/${v8BundleProof.checkedBundles} (${v8BundleProof.keepNamesClean ? '0 __name()' : 'keepNames detected'}) |`,
    '',
    '## Category Breakdown',
    '',
    '| Category | Passing | Violations | Compliance |',
    '| --- | --- | --- | --- |',
  ]

  for (let i = 0, { length } = scorecard.byCategory; i < length; i += 1) {
    const cat = scorecard.byCategory[i]!
    lines.push(
      `| ${cat.category} | ${cat.passing}/${cat.total} | ${cat.violations} | ${cat.compliancePct}% |`,
    )
  }

  lines.push(
    '',
    '## Per-Law Impact',
    '',
    '| Law | Category | Status | Auto-Fix | Concrete Win |',
    '| --- | --- | --- | --- | --- |',
  )

  for (let i = 0, { length } = scorecard.laws; i < length; i += 1) {
    const row = scorecard.laws[i]!
    lines.push(
      `| \`${row.id}\` | ${row.category} | ${row.passing ? 'PASS' : `FAIL (${row.violations})`} | ${row.autoFixable ? 'Yes' : 'No'} | ${row.concreteWin} |`,
    )
  }

  return `${lines.join('\n')}\n`
}

export function runScorecardCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const scorecard = buildLawScorecard(rootDir, {
    includeRuntimeProof: args.includes('--runtime-proof'),
  })
  if (args.includes('--sarif')) {
    console.log(JSON.stringify(scorecardToSarif(scorecard), null, 2))
  } else if (args.includes('--markdown')) {
    process.stdout.write(renderScorecardMarkdown(scorecard))
  } else if (args.includes('--json')) {
    process.stdout.write(renderScorecardJson(scorecard))
  } else {
    console.log(
      `Law impact scorecard: ${scorecard.totals.passingLaws}/${scorecard.totals.totalLaws} laws passing (${scorecard.totals.compliancePct}%), ${scorecard.totals.autoFixableLaws} auto-fixable, ${scorecard.v8BundleProof.latin1Bundles}/${scorecard.v8BundleProof.checkedBundles} Latin-1 bundles.`,
    )
  }
  return scorecard.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Emit quantified Code-is-Law impact scorecard in JSON, SARIF 2.1.0, or Markdown',
  help: 'Usage: node scorecard.mts [--json|--sarif|--markdown] [--runtime-proof]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runScorecardCli(process.argv.slice(2)), SCRIPT_META)
}

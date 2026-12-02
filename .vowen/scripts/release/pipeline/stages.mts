/**
 * @file Pure release-pipeline sequencing. Owns the stage order, the
 *   receipt-currency rules (tree stages key on the HEAD sha they passed at;
 *   release stages key on the user-named target version, with bump additionally
 *   bound to the verified post-bump HEAD), the run plan
 *   (which stages still need to run, and the bump HARD STOP when no
 *   `--version` has been named). Everything here is a pure function over
 *   plain data — the effectful runners live in runners.mts.
 */

import type { PipelineState, StageReceipt } from './state.mts'

/**
 * The RELEASE pipeline stages, in execution order — readiness gates through
 * the bump commit. The version tag is reserved before staging so packed
 * README links resolve. The immutable GitHub release is deliberately NOT
 * here: the publish pipeline creates it only after approval and confirmed
 * registry publication. A STAGED package is not published — staging may
 * never be approved — so a release cut before approval can mark a version
 * that never shipped.
 */
export const RELEASE_STAGE_ORDER = [
  'preflight',
  'exports',
  'files',
  'ci',
  'bump-stop',
  'bump',
] as const

/**
 * The PUBLISH pipeline run stages, in execution order — registry staging for
 * the version the RELEASE pipeline bumped. `approve` is deliberately NOT
 * here: the readiness `run` never promotes. The `publish:npm` coordinator
 * performs approval after staged-byte identity checks. The full order is
 * stage-publish → verify → approve → release: verify proves the staged bytes
 * are this tree's, then a human is asked to promote — after a
 * successful approve the SAME invocation continues into the release stage, so
 * one promote command creates the GitHub release behind the confirmed
 * publish; the version tag already points at the signed bump commit.
 */
export const PUBLISH_STAGE_ORDER = ['stage-publish', 'verify'] as const

/**
 * Both pipelines' run stages — the union used for shared receipt and
 * description typing (`StageId`, `STAGE_DESCRIPTIONS`, `PipelineState.stages`).
 * `release` is last: it is never part of a planned run (neither order lists
 * it) — it only runs as the post-approve continuation of `--approve`.
 */
export const RUN_STAGE_ORDER = [
  ...RELEASE_STAGE_ORDER,
  'cover',
  ...PUBLISH_STAGE_ORDER,
  'release',
] as const

export type RunStageId = (typeof RUN_STAGE_ORDER)[number]

export type StageId = RunStageId | 'approve'

/**
 * Every stage in canonical execution order, for `--status` rendering: the
 * readiness chain, then registry staging + verify, then the explicit approve,
 * then the release — cut LAST, after the publish is live.
 */
export const STATUS_STAGE_ORDER: readonly StageId[] = [
  ...RELEASE_STAGE_ORDER,
  'cover',
  ...PUBLISH_STAGE_ORDER,
  'approve',
  'release',
]

/**
 * Stages before the bump hard-stop: they gate the TREE, so their receipts key
 * on the HEAD sha they passed at.
 */
export const TREE_STAGES: readonly RunStageId[] = [
  'preflight',
  'cover',
  'exports',
  'files',
  'ci',
]

/**
 * What a stage's receipt is keyed on: tree stages on the HEAD sha (a moved
 * head re-runs them), release stages on the target version (the bump commit
 * moves HEAD by design, so a sha key would self-invalidate).
 */
export function stageKeyKind(stage: StageId): 'tree' | 'version' {
  return (TREE_STAGES as readonly string[]).includes(stage) ? 'tree' : 'version'
}

/**
 * One-line purpose per stage, for the readiness summary.
 */
export const STAGE_DESCRIPTIONS: Readonly<Record<StageId, string>> = {
  approve:
    'attended npm approval after staged-byte integrity verification; coordinator continues to release finalization',
  bump: 'bump.mts: CHANGELOG + bump commit, then exact-head remote CI',
  'bump-stop': 'HARD STOP — the USER names X.Y.Z; --version resumes',
  ci: 'commit prepared files surgically; require green CI on the pushed head',
  cover:
    'optional quality follow-up: pnpm run cover + gen/coverage-badge refresh',
  exports: 'exports map ↔ public files agree (public-files-are-exported)',
  files: 'pnpm pack tarball inspected (pack-contents-are-clean)',
  preflight:
    'pnpm run update → pnpm i → generated-artifact rebuild → check --all',
  release:
    'immutable GH release (draft → upload → undraft) after approval + registry liveness; verifies the pre-reserved vX.Y.Z tag',
  'stage-publish':
    'dispatch + watch publish-npm.yml (CI stages to npm under OIDC; nothing public yet; requires a bump receipt; --local stages from this machine)',
  verify:
    'pre-approve integrity gate (verifyStagedEntry vs staged shasum) + stash the release-asset checksums',
}

/**
 * Whether an existing receipt still satisfies a stage. A receipt counts only
 * when it passed,
 * was not a dry run, and its currency key matches: HEAD sha for tree stages,
 * target version for release stages. A bump receipt additionally binds the
 * exact post-bump HEAD. It may supersede tree-stage keys only at that HEAD.
 */
export function isReceiptCurrent(
  receipt: StageReceipt | undefined,
  config: {
    headSha: string
    stage: StageId
    targetVersion: string | undefined
  },
): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!receipt || receipt.dryRun) {
    return false
  }
  if (
    receipt.status === 'blocked' ||
    receipt.status === 'failed' ||
    (cfg.stage === 'ci' && receipt.status === 'deferred')
  ) {
    return false
  }
  if (stageKeyKind(cfg.stage) === 'tree') {
    return receipt.key === cfg.headSha
  }
  if (cfg.targetVersion === undefined || receipt.key !== cfg.targetVersion) {
    return false
  }
  return cfg.stage !== 'bump' || receipt.headSha === cfg.headSha
}

export interface RunPlan {
  /**
   * True when the plan stops at the bump hard-stop: readiness stages are
   * planned/complete but no user-named version exists yet.
   */
  awaitingVersion: boolean
  /**
   * Stages already satisfied by a current receipt, in order.
   */
  satisfied: RunStageId[]
  /**
   * Stages that still need to run, in order.
   */
  toRun: RunStageId[]
}

/**
 * Compute the run plan: walk RUN_STAGE_ORDER, skip stages with a current
 * receipt, and stop at `bump-stop` when no target version has been named —
 * the bump hard-stop is a first-class pipeline state, not an error. A current
 * bump receipt for this exact HEAD supersedes stale tree-stage receipts.
 */
export function planRun(
  state: PipelineState,
  config: { headSha: string; stageOrder?: readonly RunStageId[] | undefined },
): RunPlan {
  const cfg = { __proto__: null, ...config } as typeof config
  // Default to the RELEASE order; the publish pipeline passes PUBLISH_STAGE_ORDER.
  const stageOrder = cfg.stageOrder ?? RELEASE_STAGE_ORDER
  const { targetVersion } = state
  const bumpCurrent = isReceiptCurrent(state.stages['bump'], {
    headSha: cfg.headSha,
    stage: 'bump',
    targetVersion,
  })
  const satisfied: RunStageId[] = []
  const toRun: RunStageId[] = []
  for (const stage of stageOrder) {
    if (stage === 'bump-stop') {
      if (targetVersion === undefined) {
        return { awaitingVersion: true, satisfied, toRun }
      }
      continue
    }
    const treeSupersededByBump = bumpCurrent && stageKeyKind(stage) === 'tree'
    const current =
      treeSupersededByBump ||
      isReceiptCurrent(state.stages[stage], {
        headSha: cfg.headSha,
        stage,
        targetVersion,
      })
    if (current) {
      satisfied.push(stage)
    } else {
      toRun.push(stage)
    }
  }
  return { awaitingVersion: false, satisfied, toRun }
}

/**
 * Re-key existing tree-stage receipts onto a new HEAD sha. Used after the ci
 * stage surgically commits the fixes the earlier gates produced: the commit
 * moves HEAD, but the committed content IS what those gates saw, so their
 * receipts stay honest under the new sha. Pure — exported for tests.
 */
export function restampTreeReceipts(
  state: PipelineState,
  newHeadSha: string,
): PipelineState {
  const stages = { ...state.stages }
  for (let i = 0, { length } = TREE_STAGES; i < length; i += 1) {
    const stage = TREE_STAGES[i]!
    const receipt = stages[stage]
    if (receipt && receipt.status !== 'failed' && !receipt.dryRun) {
      stages[stage] = { ...receipt, key: newHeadSha }
    }
  }
  return { ...state, stages }
}

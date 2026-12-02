/**
 * @file Staging runners for the post-hard-stop pipeline: the bump stage
 *   (bump.mts owns the version write) and the staged `npm publish`
 *   (REMOTE-FIRST: dispatch + watch publish-npm.yml so the upload runs in CI
 *   under OIDC; `--local` is the explicit offline escape into npm-publish.mts
 *   ). Nothing goes public here — staging is server-side on npm.
 */

import { changelogVersionHint } from '../../../changelog/commits.mts'
import { resolveBumpScript } from '../../../registry/npm/bump.mts'
import { buildWorkflowRunArgs } from '../../../registry/remote-dispatch.mts'
import {
  buildNpmPublishSpec,
  NPM_PUBLISH_WORKFLOW,
} from '../../../npm/publish/run.mts'
import { resolveNpmWorkspaceLayout } from '../../../registry/npm/workspace.mts'
import { resolveNpmPublishContext } from '../../../registry/npm/publish-context.mts'
import { checkStageAvailability } from './stage-availability.mts'
import { headIsOnOrigin } from '../gate-runners.mts'
import { readPkg, resolveDeps } from '../deps.mts'
import { isCommitSha } from '../staged-commit.mts'

import type { RunnerDeps, StageOutcome } from '../deps.mts'

// ── stage 7: bump ──────────────────────────────────────────────────────────

/**
 * Bump stage: translate the USER-named version into the `--release-as` level
 * that makes bump.mts land exactly there, run bump.mts (the sole owner of
 * the version write + CHANGELOG + bump commit), then verify package.json
 * actually reads the named version. The pipeline never writes a version.
 */
export async function runBumpStage(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
  targetVersion: string
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const pkg = readPkg(cfg.cwd)
  if (pkg.version === cfg.targetVersion) {
    return {
      detail: `package.json already reads ${cfg.targetVersion} — bump previously applied`,
      status: 'passed',
    }
  }
  // A committed `X.Y.Z-prerelease` hint already names the landing spot.
  // When the target IS the hint's base, bump.mts consumes the hint on its
  // own — run it with no --release-as. Otherwise forward the USER-named
  // version EXACTLY (`--release-as X.Y.Z`): translating it into a level is
  // lossy, because bump.mts increments from the released base (registry +
  // last tag), never the manifest, so base+level can land on a different
  // version than the one the user named.
  const hinted = changelogVersionHint(pkg.version)
  const hintNamesTarget = hinted === cfg.targetVersion
  const levelArgs: string[] = []
  let bumpMode = `the committed ${pkg.version} hint`
  if (!hintNamesTarget) {
    levelArgs.push('--release-as', cfg.targetVersion)
    bumpMode = `--release-as ${cfg.targetVersion}`
  }
  // Overlay-first: a repo-specific scripts/repo/bump.mts (monorepo / custom
  // bumps, e.g. vowen-registry's publishConfig.directory subject) wins over
  // the canonical .vowen/scripts/release/bump/run.mts — same precedence as the CI bump.
  const args = [resolveBumpScript(cfg.cwd), ...levelArgs]
  if (cfg.dryRun) {
    args.push('--dry-run')
  }
  const code = await deps.runInherit('node', args, cfg.cwd)
  if (code !== 0) {
    return {
      detail:
        `bump.mts exited ${code}.\n` +
        `  Fix: read its error above (empty changelog? version policy?), resolve, re-run.`,
      status: 'failed',
    }
  }
  if (cfg.dryRun) {
    return {
      detail: `[dry-run] bump.mts preview for ${cfg.targetVersion} (${bumpMode})`,
      status: 'passed',
    }
  }
  const after = readPkg(cfg.cwd)
  if (after.version !== cfg.targetVersion) {
    return {
      detail:
        `bump landed on the wrong version.\n` +
        `  Where: package.json after bump.mts (${bumpMode})\n` +
        `  Saw ${after.version}, wanted ${cfg.targetVersion}.\n` +
        `  Fix: reconcile the named version with bump.mts's computation (it increments from ${pkg.version}).`,
      status: 'failed',
    }
  }
  return {
    detail: `bump.mts committed chore: bump version to ${cfg.targetVersion} (${bumpMode})`,
    status: 'passed',
  }
}

// ── stage 8: staged `npm publish` ────────────────────────────────────────────

// How long the runner waits for the dispatched publish-npm.yml run to appear
// in `gh run list` (GitHub creates the run asynchronously after the dispatch
// accepts). 24 × 5s = 2 minutes, far beyond the observed single-digit-second
// lag.
const DISPATCHED_RUN_POLL_INTERVAL_MS = 5000
const DISPATCHED_RUN_POLL_ATTEMPTS = 24

/**
 * The newest publish-npm.yml run id, or undefined when there is none (or the
 * listing failed — the caller treats both the same: no observable run yet).
 */
async function latestPublishRunId(
  deps: { runCapture: ResolvedRunCapture },
  cwd: string,
): Promise<string | undefined> {
  const list = await deps.runCapture(
    'gh',
    [
      'run',
      'list',
      '--workflow',
      NPM_PUBLISH_WORKFLOW,
      '--json',
      'databaseId',
      '--limit',
      '1',
    ],
    cwd,
  )
  if (list.code !== 0) {
    return undefined
  }
  try {
    const runs = JSON.parse(list.stdout || '[]') as Array<{
      databaseId?: number | string | undefined
    }>
    const id = runs[0]?.databaseId
    return id === undefined ? undefined : String(id)
  } catch {
    return undefined
  }
}

type ResolvedRunCapture = (
  cmd: string,
  args: string[],
  cwd: string,
) => Promise<{ stdout: string; code: number }>

/**
 * The head sha a dispatched workflow run checked out — the commit the staged
 * bytes were actually built from. Recorded on the stage-publish receipt so the
 * release stage tags THAT commit instead of inferring it from the package.json
 * version flip (see staged-commit.mts). Returns undefined when the run's head
 * cannot be read; the caller records the honest "unknown" rather than
 * substituting local HEAD, which is exactly the wrong-commit guess this whole
 * record exists to stop.
 */
async function dispatchedRunHeadSha(
  deps: { runCapture: ResolvedRunCapture },
  runId: string,
  cwd: string,
): Promise<string | undefined> {
  const view = await deps.runCapture(
    'gh',
    ['run', 'view', runId, '--json', 'headSha'],
    cwd,
  )
  if (view.code !== 0) {
    return undefined
  }
  try {
    const parsed = JSON.parse(view.stdout || '{}') as {
      headSha?: string | undefined
    }
    return isCommitSha(parsed.headSha) ? parsed.headSha : undefined
  } catch {
    return undefined
  }
}

/**
 * Stage-publish, REMOTE-FIRST: dispatch the repo's publish-npm.yml workflow
 * (`gh workflow run` — the staged upload then runs in CI under the OIDC
 * trusted-publisher token, no local `npm login`) and WATCH the run to
 * completion. Staging is server-side on npm, so the verify stage sees the
 * staged entry regardless of where the upload ran. `local: true` is the
 * explicit offline escape: defer to the owning local runner
 * (`npm-publish.mts`) from this machine instead. Either way nothing
 * goes public here; auth is browser-based (web) — never an --otp flag.
 */
export async function runStagePublish(config: {
  cwd: string
  distTag: string
  dryRun: boolean
  // Explicit --local escape for genuinely offline use: stage from THIS
  // machine via npm-publish.mts instead of dispatching CI.
  local?: boolean | undefined
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  if (cfg.local === true) {
    const availability = await prepareStageAvailability(cfg)
    if (availability.status !== 'passed') {
      return availability
    }
    return await runLocalStagePublish(cfg, deps)
  }
  const spec = buildNpmPublishSpec(
    {
      distTag: cfg.distTag,
      ref: undefined,
      repo: undefined,
    },
    resolveNpmPublishContext(resolveNpmWorkspaceLayout(cfg.cwd)),
  )
  if (cfg.dryRun) {
    return {
      detail:
        `[dry-run] would dispatch \`gh ${buildWorkflowRunArgs(spec).join(' ')}\` ` +
        `and watch the run (CI stages under OIDC; --local stages from this machine)`,
      status: 'passed',
    }
  }
  // The dispatched workflow checks out the ORIGIN default branch — an unpushed
  // bump commit would stage the wrong version. Fail early, not in CI.
  const head = await deps.runCapture('git', ['rev-parse', 'HEAD'], cfg.cwd)
  const sha = head.stdout.trim()
  if (!(await headIsOnOrigin(sha, cfg.cwd, deps))) {
    return {
      detail:
        `HEAD ${sha.slice(0, 12)} (the bump commit) is not on origin — the dispatched ` +
        `${NPM_PUBLISH_WORKFLOW} run stages from the origin default branch.\n` +
        `  Fix: push the bump commit, then re-run; or re-run with --local for a genuinely offline staging.`,
      status: 'failed',
    }
  }
  const availability = await prepareStageAvailability(cfg)
  if (availability.status !== 'passed') {
    return availability
  }
  // Baseline BEFORE dispatching so the watcher can tell the new run apart
  // from a previous one of the same workflow.
  const baseline = await latestPublishRunId(deps, cfg.cwd)
  const dispatched = await deps.runInherit(
    'gh',
    buildWorkflowRunArgs(spec),
    cfg.cwd,
  )
  if (dispatched !== 0) {
    return {
      detail:
        `\`gh workflow run ${NPM_PUBLISH_WORKFLOW}\` exited ${dispatched}.\n` +
        `  Fix: check \`gh auth status\` and that ${NPM_PUBLISH_WORKFLOW} exists on the origin default branch, then re-run.`,
      status: 'failed',
    }
  }
  let runId: string | undefined
  for (let i = 0; i < DISPATCHED_RUN_POLL_ATTEMPTS; i += 1) {
    // Polling is strictly sequential.
    // eslint-disable-next-line no-await-in-loop -- polling
    await deps.sleep(DISPATCHED_RUN_POLL_INTERVAL_MS)
    // Polling is strictly sequential.
    // eslint-disable-next-line no-await-in-loop -- polling
    const id = await latestPublishRunId(deps, cfg.cwd)
    if (id !== undefined && id !== baseline) {
      runId = id
      break
    }
  }
  if (runId === undefined) {
    return {
      detail:
        `dispatched ${NPM_PUBLISH_WORKFLOW}, but no new run appeared in \`gh run list\` ` +
        `after ${Math.round((DISPATCHED_RUN_POLL_ATTEMPTS * DISPATCHED_RUN_POLL_INTERVAL_MS) / 1000)}s.\n` +
        `  Fix: check the repo's Actions tab; when the run exists, re-run — the verify stage picks up the staged entry.`,
      status: 'failed',
    }
  }
  const watched = await deps.runInherit(
    'gh',
    ['run', 'watch', runId, '--exit-status'],
    cfg.cwd,
  )
  if (watched !== 0) {
    return {
      detail:
        `${NPM_PUBLISH_WORKFLOW} run ${runId} FAILED (gh run watch exited ${watched}).\n` +
        `  Fix: read \`gh run view ${runId} --log-failed\`, resolve, re-run.`,
      status: 'failed',
    }
  }
  // The commit the STAGED BYTES came from is the run's head sha, not local
  // HEAD and not the version-flip commit — CI staged from whatever the origin
  // default branch pointed at when the dispatch landed.
  const stagedSha = await dispatchedRunHeadSha(deps, runId, cfg.cwd)
  return {
    detail:
      `staged to npm by ${NPM_PUBLISH_WORKFLOW} run ${runId} (tag ${cfg.distTag}); not public until --approve; ` +
      (stagedSha
        ? `staged from commit ${stagedSha.slice(0, 12)} (the run's head)`
        : `staged commit UNKNOWN — \`gh run view ${runId} --json headSha\` gave no usable sha, ` +
          `so the release/reconcile paths fall back to the version-flip commit`),
    stagedSha,
    status: 'passed',
  }
}

async function prepareStageAvailability(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  if (config.dryRun) {
    return await checkStageAvailability({ ...config, targets: [] })
  }
  const layout = resolveNpmWorkspaceLayout(config.cwd)
  const targets =
    layout.kind === 'multi' ? layout.packages : [readPkg(config.cwd)]
  return await checkStageAvailability({ ...config, targets })
}

/**
 * The --local staging leg: defer to the owning publish runner
 * (`npm-publish.mts`), which refuses already-published versions
 * registry read first, and adds --provenance under GITHUB_ACTIONS.
 */
async function runLocalStagePublish(
  cfg: { cwd: string; distTag: string; dryRun: boolean },
  deps: {
    runCapture: ResolvedRunCapture
    runInherit: (c: string, a: string[], d: string) => Promise<number>
  },
): Promise<StageOutcome> {
  const args = ['.vowen/scripts/npm/publish/run-cli.mts', '--tag', cfg.distTag]
  if (cfg.dryRun) {
    args.push('--dry-run')
  }
  const code = await deps.runInherit('node', args, cfg.cwd)
  if (code !== 0) {
    return {
      detail:
        `npm-publish.mts exited ${code}.\n` +
        `  Fix: read its error above (already published? auth? pack failure?), resolve, re-run.`,
      status: 'failed',
    }
  }
  if (cfg.dryRun) {
    return {
      detail:
        '[dry-run] pnpm stage publish validated pack + manifest, no upload (--local)',
      status: 'passed',
    }
  }
  // Local staging packs THIS working tree, so the staged bytes came from the
  // commit HEAD points at right now — read it after the upload, not before, so
  // the record names the tree that was actually packed.
  const head = await deps.runCapture('git', ['rev-parse', 'HEAD'], cfg.cwd)
  const sha = head.code === 0 ? head.stdout.trim() : ''
  const stagedSha = isCommitSha(sha) ? sha : undefined
  return {
    detail:
      `staged to npm from this machine (--local, tag ${cfg.distTag}); not public until --approve; ` +
      (stagedSha
        ? `staged from commit ${stagedSha.slice(0, 12)} (local HEAD)`
        : 'staged commit UNKNOWN — `git rev-parse HEAD` gave no usable sha, so the ' +
          'release/reconcile paths fall back to the version-flip commit'),
    stagedSha,
    status: 'passed',
  }
}

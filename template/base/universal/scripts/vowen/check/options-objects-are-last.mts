#!/usr/bin/env node
/*
 * @file `check --all` gate: a trailing optional parameter is an options
 *   object, never a dangling scalar. `f(a, { top: -10 })` reads as one
 *   labeled bag at the call site; `f(a, 10)` is an unnamed mystery the
 *   reader has to chase to the signature — and the third such param forces
 *   the call to juggle order instead of names. Text-scan over exported
 *   function signatures, offline, lint-style; a param is an options object
 *   when it is NAMED like one (options/opts/config/cfg/settings/params) or
 *   TYPED like one (an object literal, Record/Partial, or an
 *   *Options/*Config/*Settings/*Params type). Pre-existing offenders ride
 *   the baseline and burn down: any NEW violation fails, and a baseline
 *   entry that stops violating fails too, so the list only shrinks.
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from '@fleet/lib-stable/globs/match'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

/**
 * The trees scanned. Both mirror copies are covered so a template payload
 * cannot ship a violation into every keel repo.
 */
export const SCAN_GLOBS: readonly string[] = [
  'scripts/**/*.mts',
  'template/base/universal/scripts/**/*.mts',
]

/**
 * Pre-existing trailing-scalar signatures, as `repoRelativePath#functionName`.
 * New violations fail; entries that stop violating fail for removal.
 */
export const TRAILING_SCALAR_BASELINE: readonly string[] = [
  'scripts/vowen/process/active-run-marker.mts#activeRunsDir',
  'scripts/vowen/ai/claude-model.mts#claudeSettingsPath',
  'scripts/vowen/ai/claude-model.mts#readClaudeModel',
  'scripts/vowen/ai/claude-model.mts#writeClaudeModel',
  'scripts/vowen/spend/claude-usage.mts#costUsage',
  'scripts/vowen/spend/claude-usage.mts#leverRate',
  'scripts/vowen/spend/claude-usage.mts#listTranscripts',
  'scripts/vowen/spend/claude-usage.mts#projectSlugFromPath',
  'scripts/vowen/spend/claude-usage.mts#readAccountIdentity',
  'scripts/vowen/spend/claude-usage.mts#readBudgetConfig',
  'scripts/vowen/spend/claude-usage.mts#renderMeterBar',
  'scripts/vowen/spend/claude-usage.mts#renderSpendMeter',
  'scripts/vowen/spend/claude-usage.mts#renderSpendMeterWide',
  'scripts/vowen/spend/claude-usage.mts#scanTranscript',
  'scripts/vowen/spend/claude-usage.mts#scanUsage',
  'scripts/vowen/ai/codex-model.mts#codexConfigPath',
  'scripts/vowen/ai/codex-model.mts#readCodexModel',
  'scripts/vowen/ai/codex-model.mts#writeCodexModel',
  'scripts/vowen/spend/codex-usage.mts#codexSessionsDir',
  'scripts/vowen/spend/codex-usage.mts#readCodexRateLimit',
  'scripts/vowen/ai/fireconnect-config.mts#fireconnectConfigPath',
  'scripts/vowen/ai/fireconnect-config.mts#readFireconnectAccountId',
  'scripts/vowen/process/fixer-lock.mts#acquireFixerLock',
  'scripts/vowen/github/ghcr-package.mts#ghcrContainerVersionsPath',
  'scripts/vowen/process/is-main-module.mts#isMainModule',
  'scripts/vowen/ai/model-choices.mts#isKnownModel',
  'scripts/vowen/ai/model-choices.mts#pickerRowsFor',
  'scripts/vowen/ai/model-choices.mts#writeModelSelection',
  'scripts/vowen/spend/offload-read.mts#readOffloadSpend',
  'scripts/vowen/spend/offload.mts#opencodeDbPath',
  'scripts/vowen/spend/offload.mts#remainingFractionFor',
  'scripts/vowen/pack/inspect.mts#readPackEntryText',
  'scripts/vowen/process/lifecycle.mts#installChildTeardown',
  'scripts/vowen/process/lifecycle.mts#teardownChildren',
  'scripts/vowen/ai/provider-models.mts#listProviderModels',
  'scripts/vowen/git/quiescence.mts#readQuiescenceSignal',
  'scripts/vowen/reports/url.mts#reportHref',
  'scripts/vowen/reports/url.mts#reportsUrl',
  'scripts/vowen/process/main/run.mts#runMain',
  'scripts/vowen/process/main/run.mts#runMainAsync',
  'scripts/vowen/spend/projection.mts#burnRate',
  'scripts/vowen/spend/report/charts.mts#drillBands',
  'scripts/vowen/spend/report/html.mts#ditherBar',
  'scripts/vowen/spend/report/path.mts#keelReportAssetPath',
  'scripts/vowen/spend/report/path.mts#keelReportAssetsDir',
  'scripts/vowen/spend/report/path.mts#keelReportDir',
  'scripts/vowen/spend/report/path.mts#keelReportPath',
  'scripts/vowen/spend/report/path.mts#spendReportPath',
  'scripts/vowen/ai/synthetic-quota.mts#readSyntheticQuota',
  'scripts/vowen/archives/tar-executable.mts#tarExecutable',
  'scripts/vowen/test-support/collection.mts#detectTestCommandRunner',
  'scripts/vowen/apple-notarize.mts#notarizeMachO',
  'scripts/vowen/apple-sign.mts#adHocSign',
  'scripts/vowen/backup-branches/prune.mts#discoverBackupRefs',
  'scripts/vowen/backup-branches/prune.mts#findUniqueContent',
  'scripts/vowen/backup-branches/prune.mts#pruneRepo',
  'scripts/vowen/backup-branches/prune.mts#resolveDefaultBranch',
  'scripts/vowen/backup-branches/prune.mts#resolveHistoryRootMs',
  'scripts/vowen/backup-branches/prune.mts#syncRemoteRefs',
  'scripts/vowen/backup-branches/stash-git.mts#gatherStashEvidence',
  'scripts/vowen/backup-branches/stash-git.mts#readStashArchiveRefs',
  'scripts/vowen/backup-branches/stash-git.mts#readStashList',
  'scripts/vowen/backup-branches/stashes.mts#sweepStashes',
  'scripts/vowen/build/infra/lib/release-checksums/core.mts#computeFileHash',
  'scripts/vowen/release/bump/run.mts#findVersionFlipCommit',
  'scripts/vowen/release/bump/run.mts#invisibleSrcCommits',
  'scripts/vowen/release/bump/run.mts#npmReleaseLane',
  'scripts/vowen/bump/changelog-sections.mts#dropChangelogUnreleasedSections',
  'scripts/vowen/cache/client.mts#restoreCache',
  'scripts/vowen/cache/restore.mts#runCacheRestore',
  'scripts/vowen/cache/save.mts#runCacheSave',
  'scripts/vowen/cache/tar-archive.mts#buildTarCreateArgs',
  'scripts/vowen/cache/tar-archive.mts#buildTarExtractArgs',
  'scripts/vowen/cache/tar-archive.mts#detectCompressionMethod',
  'scripts/vowen/cache/tar-archive.mts#tarCompressionCreateArgs',
  'scripts/vowen/cache/tar-archive.mts#tarCompressionExtractArgs',
  'scripts/vowen/check/action-pins-are-current.mts#closureFor',
  'scripts/vowen/check/added-statements-are-covered.mts#findUncoveredAddedStatements',
  'scripts/vowen/check/agent-offload-routes-are-declared.mts#agentFiles',
  'scripts/vowen/check/catalog-pins-are-not-deprecated.mts#probeCatalogPins',
  'scripts/vowen/check/comment-markers-are-honeypot-inert.mts#findUnknownNamespaced',
  'scripts/vowen/check/comment-markers-are-honeypot-inert.mts#scanAll',
  'scripts/vowen/check/design-skill-cluster-is-connected.mts#findMissingDesignSkillLinks',
  'scripts/vowen/check/dispatch-table-is-current.mts#dispatchManifestIsCurrent',
  'scripts/vowen/check/dispatch-table-is-current.mts#dispatchTableIsCurrent',
  'scripts/vowen/check/docs-file-references-resolve.mts#classifyCandidates',
  'scripts/vowen/check/endpoints-are-outside-china-jurisdiction.mts#scanEndpoints',
  'scripts/vowen/check/entry-scripts-are-born-tested.mts#grandfatheredScripts',
  'scripts/vowen/check/entry-scripts-are-born-tested.mts#scanUntested',
  'scripts/vowen/check/entry-scripts-are-born-tested.mts#updateBaseline',
  'scripts/vowen/check/entry-scripts-are-fail-soft.mts#scan',
  'scripts/vowen/check/entry-scripts-are-self-describing.mts#scan',
  'scripts/vowen/check/external-tools-are-declared-once.mts#findDuplicateTools',
  'scripts/vowen/check/gh-default-repo-matches-origin.mts#applyGhDefaultRepoFix',
  'scripts/vowen/check/gh-default-repo-matches-origin.mts#detectGhDefaultRepoGap',
  'scripts/vowen/check/go-deps-are-soaked.mts#findGoSoakViolations',
  'scripts/vowen/check/hook-registry-is-current.mts#staleBullets',
  'scripts/vowen/check/hook-verdicts-are-typed.mts#grandfatheredHooks',
  'scripts/vowen/check/hook-verdicts-are-typed.mts#scanHandTypedVerdicts',
  'scripts/vowen/check/hook-verdicts-are-typed.mts#updateBaseline',
  'scripts/vowen/check/long-doc-sections-are-folded.mts#findUnfoldedSections',
  'scripts/vowen/check/memories-are-codified-at-commit.mts#memoryStoreDir',
  'scripts/vowen/check/package-files-are-allowlisted.mts#runCheck',
  'scripts/vowen/check/payload-importers-are-preserved.mts#readAppliedPaths',
  'scripts/vowen/check/payload-importers-are-preserved.mts#readCommittedLockfile',
  'scripts/vowen/check/private-packages-are-unpublishable.mts#deriveExplicitName',
  'scripts/vowen/check/private-packages-are-unpublishable.mts#findViolations',
  'scripts/vowen/check/public-files-are-exported.mts#collectExportTargets',
  'scripts/vowen/check/public-files-are-exported.mts#collectPublicFiles',
  'scripts/vowen/check/skill-system-is-coherent.mts#findSkillSystemDefects',
  'scripts/vowen/check/submodules-are-rooted-in-upstream.mts#grandfatheredSubmodulePaths',
  'scripts/vowen/check/submodules-are-rooted-in-upstream.mts#scanMisrootedSubmodules',
  'scripts/vowen/check/submodules-are-rooted-in-upstream.mts#updateBaseline',
  'scripts/vowen/check/tracked-files-are-within-size-cap.mts#scanDirectory',
  'scripts/vowen/check/tracked-files-are-within-size-cap.mts#validateFileSizes',
  'scripts/vowen/check/vite-is-rolldown-native.mts#esbuildAllowReason',
  'scripts/vowen/check/webhooks-are-allowlisted.mts#hookIsAllowed',
  'scripts/vowen/check/webhooks-are-allowlisted.mts#webhookFindings',
  'scripts/vowen/clipboard-decode.mts#copyToClipboard',
  'scripts/vowen/clipboard-decode.mts#main',
  'scripts/vowen/cover/report.mts#topUncoveredBranchFiles',
  'scripts/vowen/cover/execution.mts#countRawV8Profiles',
  'scripts/vowen/cover/rust-lane.mts#rustupFirstEnv',
  'scripts/vowen/estimate-ai-cost.mts#anthropicDefaultModelId',
  'scripts/vowen/external-tools/_shared.mts#resolveManifestPaths',
  'scripts/vowen/external-tools/add.mts#buildGithubEntry',
  'scripts/vowen/external-tools/add.mts#buildNpmEntry',
  'scripts/vowen/external-tools/add.mts#main',
  'scripts/vowen/external-tools/add.mts#parseArgs',
  'scripts/vowen/external-tools/delete.mts#main',
  'scripts/vowen/external-tools/delete.mts#parseArgs',
  'scripts/vowen/external-tools/edit.mts#main',
  'scripts/vowen/external-tools/edit.mts#parseArgs',
  'scripts/vowen/external-tools/github.mts#pickNewestSoakedRelease',
  'scripts/vowen/external-tools/github.mts#planGithubUpdate',
  'scripts/vowen/external-tools/install-cloned.mts#clonedToolsDir',
  'scripts/vowen/external-tools/list.mts#main',
  'scripts/vowen/external-tools/list.mts#parseArgs',
  'scripts/vowen/external-tools/prune.mts#isSoakBypassStale',
  'scripts/vowen/external-tools/prune.mts#main',
  'scripts/vowen/external-tools/prune.mts#parseArgs',
  'scripts/vowen/external-tools/prune.mts#planManifestPrune',
  'scripts/vowen/external-tools/show.mts#main',
  'scripts/vowen/external-tools/show.mts#parseArgs',
  'scripts/vowen/external-tools/update.mts#main',
  'scripts/vowen/external-tools/update.mts#parseArgs',
  'scripts/vowen/external-tools/update.mts#planAllUpdates',
  'scripts/vowen/fix.mts#main',
  'scripts/vowen/keel-url-action.mts#main',
  'scripts/vowen/gen/hook-dispatch.mts#generateDispatchTableSource',
  'scripts/vowen/gen/hook-dispatch.mts#renderDispatchTable',
  'scripts/vowen/gen/package-exports.mts#buildBrowserField',
  'scripts/vowen/gen/package-exports.mts#buildExportsMap',
  'scripts/vowen/gen/package-exports.mts#isPrivatePath',
  'scripts/vowen/gen/package-exports.mts#privatePathMatcher',
  'scripts/vowen/go-publish.mts#runGoPublish',
  'scripts/vowen/grant-ruleset-bypass.mts#runGh',
  'scripts/vowen/hide-comments.mts#isBotAuthor',
  'scripts/vowen/land.mts#main',
  'scripts/vowen/land-work/message.mts#commitMessage',
  'scripts/vowen/lib/api-docs/docs-artifact.mts#formatGeneratedDoc',
  'scripts/vowen/lib/api-docs/docs-artifact.mts#isDocsArtifactEnabled',
  'scripts/vowen/lib/catalog-diff.mts#catalogsForDowngradeCheck',
  'scripts/vowen/lib/claude-md-trim.mts#applyClaudeMdTrim',
  'scripts/vowen/lib/claude-md-trim.mts#trimKeelBlockToFit',
  'scripts/vowen/lib/exports-conditions.mts#collectTypesTargets',
  'scripts/vowen/lib/npm-version-policy.mts#isPastSoak',
  'scripts/vowen/lib/release-anchor.mts#findVersionFlipCommit',
  'scripts/vowen/lib/release-anchor.mts#lastReleaseTag',
  'scripts/vowen/lib/release-anchor.mts#readCommitStream',
  'scripts/vowen/lint-github-settings/detect.mts#detectInstalledApps',
  'scripts/vowen/lint-github-settings/detect.mts#detectLocalShadows',
  'scripts/vowen/lint-github-settings/detect.mts#loadCustomProperties',
  'scripts/vowen/lint-rust.mts#buildPinnedSpawn',
  'scripts/vowen/lint-rust.mts#readPinnedChannel',
  'scripts/vowen/lockstep/manifest.mts#loadManifestTree',
  'scripts/vowen/npm/auth/run.mts#buildPtyInvocation',
  'scripts/vowen/offload-providers.mts#authenticatedProviders',
  'scripts/vowen/offload-providers.mts#loginCommand',
  'scripts/vowen/offload-providers.mts#modelCounts',
  'scripts/vowen/paths.mts#findKeelConfig',
  'scripts/vowen/paths.mts#loadKeelConfig',
  'scripts/vowen/paths.mts#readInstalledDependencyIds',
  'scripts/vowen/paths.mts#repoCompilesRust',
  'scripts/vowen/github/pr/care/bots.mts#collectBotFeedback',
  'scripts/vowen/github/pr/care/bots.mts#listReviewThreads',
  'scripts/vowen/github/pr/care/bots.mts#minimizeComment',
  'scripts/vowen/github/pr/care/bots.mts#replyToReviewComment',
  'scripts/vowen/github/pr/care/bots.mts#resolveReviewThread',
  'scripts/vowen/github/pr/care/branch.mts#fetchTrackingSha',
  'scripts/vowen/github/pr/care/branch.mts#worktreeFor',
  'scripts/vowen/github/pr/care/gh.mts#ghGraphql',
  'scripts/vowen/github/pr/care/gh.mts#ghRestJson',
  'scripts/vowen/pre-push-gate.mts#runGate',
  'scripts/vowen/preflight.mts#main',
  'scripts/vowen/prepare.mts#launcherIsBroken',
  'scripts/vowen/registry/cargo/bump.mts#cargoReleaseLane',
  'scripts/vowen/registry/cargo/bump.mts#cargoVersionManifestPath',
  'scripts/vowen/registry/cargo/placeholder.mts#assemblePlaceholderDir',
  'scripts/vowen/registry/cargo/placeholder.mts#resolveCratesToken',
  'scripts/vowen/registry/cargo/shared.mts#readCargoPackage',
  'scripts/vowen/registry/cargo/shared.mts#readPublishableCargoPackages',
  'scripts/vowen/registry/gh-auth.mts#ghAuthProblems',
  'scripts/vowen/registry/npm/bump.mts#resolveBumpScript',
  'scripts/vowen/registry/npm/settings/org-web.mts#sendOrgInvite',
  'scripts/vowen/registry/npm/pinned-npm.mts#pinnedNpmCandidates',
  'scripts/vowen/registry/npm/placeholder.mts#assemblePlaceholderDir',
  'scripts/vowen/registry/npm/registry.mts#cacheBustedRead',
  'scripts/vowen/registry/npm/shared.mts#readPackageJson',
  'scripts/vowen/registry/npm/staged-browser-parse.mts#parseStagedPayload',
  'scripts/vowen/registry/npm/threat-scan.mts#collectThreatFailures',
  'scripts/vowen/registry/npm/settings/trust.mts#isPtyAllocationFailure',
  'scripts/vowen/registry/shared.mts#formatApproveHandoff',
  'scripts/vowen/registry/shared.mts#logApproveHandoff',
  'scripts/vowen/registry/keel-oauth.mts#discoverAuthServer',
  'scripts/vowen/registry-publish-date.mts#fetchPackagePublishDate',
  'scripts/vowen/researching-recency/lib/dedupe.mts#dedupeItems',
  'scripts/vowen/researching-recency/lib/dedupe.mts#getNgrams',
  'scripts/vowen/researching-recency/lib/plan.mts#defaultPlan',
  'scripts/vowen/researching-recency/lib/relevance.mts#tokenOverlapRelevance',
  'scripts/vowen/researching-recency/lib/signals.mts#freshness',
  'scripts/vowen/researching-recency/lib/signals.mts#recencyScore',
  'scripts/vowen/scanning-vulns/lib/collate.mts#lowConfidenceCount',
  'scripts/vowen/serve/reports.mts#isServerUp',
  'scripts/vowen/setup/index.mts#run',
  'scripts/vowen/soak-rules.mts#excludeEntryMatches',
  'scripts/vowen/vowen-lib-cascade/commands.mts#runDeferred',
  'scripts/vowen/vowen-lib-cascade/drive.mts#driveStage',
  'scripts/vowen/vowen-lib-cascade/drive.mts#stageRepoDir',
  'scripts/vowen/spend-forecast.mts#writeAllowance',
  'scripts/vowen/sync-oxlint-rules.mts#formatViaOxfmt',
  'scripts/vowen/test-runner/git-files.mts#gitFiles',
  'scripts/vowen/update/go.mts#fetchVersionTimeWithFallback',
  'scripts/vowen/update/node.mts#main',
  'scripts/vowen/util/multi-package-publish-verify.mts#extractVersionFromTag',
  'scripts/vowen/util/multi-package-publish-verify.mts#verifyAttestation',
  'scripts/vowen/util/parse-args.mts#getPositionalArgs',
  'scripts/vowen/util/parse-args.mts#hasFlag',
  'scripts/vowen/util/run-command.mts#waitForStdioFlush',
  'scripts/vowen/vendor-actions.mts#isSoaked',
  'scripts/vowen/whose-work.mts#main',
  'scripts/repo/_shared/oci-registry.mts#buildDescriptor',
  'scripts/repo/anti-keel-tooling.mts#antiKeelDeps',
  'scripts/repo/bundle-release.mts#deriveTag',
  'scripts/repo/bundle-release.mts#main',
  'scripts/repo/check/categorical-prose-bans-are-live.mts#main',
  'scripts/repo/check/keel-has-no-keel-only-refs.mts#findKeelRefs',
  'scripts/repo/check/keel-has-no-keel-only-refs.mts#scanFile',
  'scripts/repo/check/keel-has-no-keel-only-refs.mts#scanTemplateBase',
  'scripts/repo/check/pbcopy-handler-is-copy-only.mts#main',
  'scripts/repo/check/scripts-have-unit-tests.mts#untestedScripts',
  'scripts/repo/constants/sync-targets.mts#resolveTargetCategories',
  'scripts/repo/constants/sync-targets.mts#resolveTargetLeaves',
  'scripts/repo/gen/animate.mts#onPlate',
  'scripts/repo/gen/bootstrap/src/ghcr-fetch.mts#fetchBlob',
  'scripts/repo/gen/bootstrap/src/ghcr-fetch.mts#fetchOciManifest',
  'scripts/repo/gen/bootstrap/src/ghcr-fetch.mts#getGhcrToken',
  'scripts/repo/gen/showcase.mts#lightDarkGlow',
  'scripts/repo/gen/keel-icon-render.mts#rasterize',
  'scripts/repo/onboard/contract.mts#greenVerdict',
  'scripts/repo/onboard/contract.mts#precedingStageIds',
  'scripts/repo/onboard/contract.mts#unmetReadinessStages',
  'scripts/repo/onboard/stage/scaffold.mts#scaffoldBackupTarballPath',
  'scripts/repo/onboarding-preflight/types.mts#formatGateLine',
  'scripts/repo/publish-bundle/fetcher-stamp.mts#fetcherManifestHashes',
  'scripts/repo/publish-bundle/manifest-tombstones.mts#movedManifestPaths',
  'scripts/repo/publish-bundle/manifest-tombstones.mts#removedManifestPaths',
  'scripts/repo/reviewing-team-prs/lib/voice.mts#readVoiceMemo',
  'scripts/repo/run-skill-keel.mts#buildLogDir',
  'scripts/repo/run-skill-keel.mts#runSkillInRepo',
  'scripts/repo/setup/pbcopy-handler.mts#appletSource',
  'scripts/repo/setup/pbcopy-handler.mts#bundlePath',
  'scripts/repo/setup/pbcopy-handler.mts#decoderPath',
  'scripts/repo/setup/pbcopy-handler.mts#installedSource',
  'scripts/repo/setup/pbcopy-handler.mts#main',
  'scripts/repo/sync-keel-about.mts#buildGhEditArgs',
  'scripts/repo/sync-keel-about.mts#buildGhViewArgs',
  'scripts/repo/sync-keel-about.mts#ghAbout',
  'scripts/repo/sync-keel-about.mts#ghSetAbout',
  'scripts/repo/commit-cascade/_shared/tree-hash.mts#hashTree',
  'scripts/repo/commit-cascade/conditional-triggers.mts#activeConditionalLayers',
  'scripts/repo/commit-cascade/dir-mirror-skip.mts#dirMirrorSkipPredicate',
  'scripts/repo/commit-cascade/splice-patched-dependencies.mts#splicePatchedDependenciesEntry',
  'scripts/repo/commit-cascade/template-layers.mts#allLayerDirs',
  'scripts/repo/commit-cascade/template-layers.mts#conditionalLayerFor',
  'scripts/repo/commit-cascade/template-layers.mts#existsInAnyLayer',
  'scripts/repo/user-global/keel-dispatch.mts#repoOwnsHook',
  'scripts/repo/validate-template.mts#buildSubChecks',
  'scripts/repo/validate-template.mts#checkJsonFiles',
  'scripts/repo/validate-template.mts#checkManifestPaths',
  'scripts/repo/validate-template.mts#checkMtsSyntax',
]

/**
 * One violation: an exported function whose trailing optional param is not
 * an options object.
 */
export interface TrailingParamViolation {
  detail: string
  relPath: string
}

// require-regex-comment: `export [async] function <name>(` — the signature
// opener; the param list is walked depth-aware from the paren.
const EXPORT_FN_RE = /export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g

const OPTIONS_NAMES = new Set([
  'cfg',
  'config',
  'options',
  'opts',
  'params',
  'settings',
])

// require-regex-comment: an object-shaped type annotation: a literal `{`, a
// Record/Partial generic, a type named *Options/*Config/*Settings/*Params, or
// `ProcessEnv` — `NodeJS.ProcessEnv` IS an index-signature record
// (`{ [key: string]: string | undefined }`), so a trailing `env` param is an
// object bag, never the unnamed scalar this gate exists to catch.
const OBJECT_TYPE_RE =
  /(?:^|[<\s{])\{|Record<|Partial<|ProcessEnv\b|\w*(?:Config|Options|Params|Settings)\b/

/**
 * The index just past the string or template literal opening at `index`. The
 * character at `index` is the quote. Escapes are consumed in pairs, so a `\"`
 * inside a default value never ends the literal early. An unterminated
 * literal returns a past-the-end index, which ends the caller's scan. Pure.
 */
export function stringLiteralEnd(text: string, index: number): number {
  const quote = text[index]
  let i = index + 1
  const { length } = text
  while (i < length && text[i] !== quote) {
    i += text.charCodeAt(i) === 92 /* '\\' */ ? 2 : 1
  }
  return i + 1
}

/**
 * The nesting delta one character applies to paren/bracket/brace depth: +1
 * for an opener, -1 for a closer, 0 for anything else. Pure.
 */
export function bracketDepthDelta(ch: string): number {
  if (ch === '(' || ch === '[' || ch === '{') {
    return 1
  }
  if (ch === ')' || ch === ']' || ch === '}') {
    return -1
  }
  return 0
}

/**
 * The index just past the top-level close paren of the param list starting
 * at `openIndex` (the position of `(`), or -1 when unbalanced. Depth-aware
 * over parens, braces, and brackets; strings and template literals skipped
 * so a paren inside a default string never miscounts. Pure.
 */
export function paramListEnd(text: string, openIndex: number): number {
  let depth = 0
  let i = openIndex
  const { length } = text
  while (i < length) {
    const ch = text[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      i = stringLiteralEnd(text, i)
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1
      if (depth === 0) {
        return i + 1
      }
    }
    i += 1
  }
  return -1
}

/**
 * Split a param list body on top-level commas (same depth/string awareness
 * as {@link paramListEnd}). Angle brackets count too: a comma inside a
 * generic type (`Record<string, string | undefined>`) is a type argument,
 * not a parameter separator. A comparison inside a DEFAULT (`x = a < b`)
 * would over-count — accepted, because defaults with raw comparisons are
 * far rarer in signatures than generic annotations. Pure — exported for
 * tests.
 */
export function splitTopLevelParams(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let angleDepth = 0
  let start = 0
  let i = 0
  const { length } = body
  while (i < length) {
    const ch = body[i]!
    if (ch === "'" || ch === '"' || ch === '`') {
      i = stringLiteralEnd(body, i)
      continue
    }
    const delta = bracketDepthDelta(ch)
    if (delta !== 0) {
      depth += delta
    } else if (ch === '<') {
      angleDepth += 1
    } else if (ch === '>' && angleDepth > 0) {
      angleDepth -= 1
    } else if (ch === ',' && depth === 0 && angleDepth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
    i += 1
  }
  const last = body.slice(start)
  if (last.trim() !== '') {
    parts.push(last)
  }
  return parts
}

/**
 * Whether a single parameter text is optional-or-defaulted AND not an
 * options object — the violation shape. Pure — exported for tests.
 */
export function isTrailingScalarParam(param: string): boolean {
  const trimmed = param.trim()
  if (trimmed === '') {
    return false
  }
  // require-regex-comment: the param NAME: first identifier, ignoring a
  // leading `...` rest marker.
  const nameMatch = /^(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(trimmed)
  if (nameMatch === null) {
    return false
  }
  const name = nameMatch[1]!
  const afterName = trimmed.slice(nameMatch[0].length)
  // An arrow-function type annotation (`isDraft: (v: string) => boolean`)
  // carries an `=` that is NOT a default value, so the arrow tokens come out
  // before the default is looked for. Without this, every required
  // callback-typed trailing param read as optional.
  const withoutArrows = afterName.replaceAll('=>', '')
  const optional =
    afterName.trimStart().startsWith('?') || withoutArrows.includes('=')
  if (!optional) {
    return false
  }
  if (OPTIONS_NAMES.has(name)) {
    return false
  }
  const annotation = afterName.includes(':')
    ? afterName.slice(afterName.indexOf(':'))
    : ''
  return !OBJECT_TYPE_RE.test(annotation)
}

/**
 * Every exported-function trailing-scalar violation in one file's text.
 * Pure — exported for tests.
 */
export function scanTrailingParams(config: {
  relPath: string
  text: string
}): TrailingParamViolation[] {
  const cfg = { __proto__: null, ...config } as typeof config
  const violations: TrailingParamViolation[] = []
  EXPORT_FN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = EXPORT_FN_RE.exec(cfg.text)) !== null) {
    const openIndex = match.index + match[0].length - 1
    const end = paramListEnd(cfg.text, openIndex)
    if (end === -1) {
      continue
    }
    const body = cfg.text.slice(openIndex + 1, end - 1)
    const params = splitTopLevelParams(body)
    const last = params[params.length - 1]
    if (last !== undefined && isTrailingScalarParam(last)) {
      violations.push({
        __proto__: null,
        detail: `\`${match[1]}\` ends on an optional scalar — fold it into a trailing options object (\`{ ... }\`), so call sites read as labeled bags`,
        relPath: cfg.relPath,
      } as TrailingParamViolation)
    }
  }
  return violations
}

/**
 * The `relPath#functionName` key a baseline entry uses.
 */
function baselineKey(relPath: string, detail: string): string {
  // require-regex-comment: the function name between backticks in the detail.
  const name = /`(\w+)`/.exec(detail)?.[1] ?? ''
  const withoutMirror = relPath.startsWith('template/base/universal/')
    ? relPath.slice('template/base/universal/'.length)
    : relPath
  return `${withoutMirror}#${name}`
}

/**
 * Scan the repo and return new violations plus stale baseline entries.
 */
export function collectViolations(
  options?: { root?: string | undefined } | undefined,
): {
  scanned: number
  staleBaseline: string[]
  violations: TrailingParamViolation[]
} {
  const { root = REPO_ROOT } = { __proto__: null, ...options } as NonNullable<
    typeof options
  >
  const files = globSync([...SCAN_GLOBS], {
    absolute: true,
    cwd: root,
    ignore: ['**/node_modules/**'],
  })
  const baseline = new Set(TRAILING_SCALAR_BASELINE)
  const seen = new Set<string>()
  // The files this tree actually scanned, mirror-normalized the way
  // baselineKey normalizes them. A baseline entry is only "stale" — spent,
  // removable — when its file WAS scanned and the violation is gone. A
  // member's tree carries scripts/vowen but neither scripts/repo nor
  // template/base/universal, so entries for those files can never be seen there;
  // counting them stale made every member fail the burn-down arm over
  // entries it could never burn.
  const scannedPaths = new Set<string>()
  const violations: TrailingParamViolation[] = []
  let scanned = 0
  for (let i = 0, { length } = files; i < length; i += 1) {
    const absPath = files[i]!
    const relPath = normalizePath(path.relative(root, absPath))
    scannedPaths.add(
      relPath.startsWith('template/base/universal/')
        ? relPath.slice('template/base/universal/'.length)
        : relPath,
    )
    let text: string
    try {
      text = readFileSync(absPath, 'utf8')
    } catch {
      continue
    }
    if (!text.includes('export')) {
      continue
    }
    scanned += 1
    for (const v of scanTrailingParams({ relPath, text })) {
      const key = baselineKey(relPath, v.detail)
      if (baseline.has(key)) {
        seen.add(key)
        continue
      }
      violations.push(v)
    }
  }
  const staleBaseline = [...baseline].filter(key => {
    const file = key.slice(0, key.indexOf('#'))
    return scannedPaths.has(file) && !seen.has(key)
  })
  return { scanned, staleBaseline, violations }
}

export function main(): void {
  const quiet = getScriptArgs().includes('--quiet')
  const { scanned, staleBaseline, violations } = collectViolations()
  let failed = false
  if (violations.length) {
    failed = true
    logger.fail(
      violations
        .map(
          v =>
            `What: a dangling trailing param.\nWhere: ${v.relPath}\nSaw: ${v.detail}.`,
        )
        .join('\n\n'),
    )
  }
  if (staleBaseline.length) {
    failed = true
    logger.fail(
      'What: baseline entries that no longer violate — remove them so the list keeps burning down.',
    )
    logger.fail(`Saw: ${staleBaseline.join(', ')}`)
  }
  if (failed) {
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      `Trailing params are options objects — ${scanned} script file(s) checked.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that trailing optional params are options objects, not dangling scalars',
  help: `Usage: node scripts/vowen/check/options-objects-are-last.mts [flags]
  --quiet   suppress the success line`,
  json: 'result',
}

// Entrypoint-guarded so importing this module for a unit test of its pure
// scanner does not run the scan.
/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */

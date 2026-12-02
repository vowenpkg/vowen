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

import { globSync } from './_shared/utils.mts'
import { debugNs } from './debug.mts'
import { normalizePath } from './_shared/paths.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

/**
 * The trees scanned. Both mirror copies are covered so a template payload
 * cannot ship a violation into every vowen repo.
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
  '.vowen/scripts/process/active-run-marker.mts#activeRunsDir',
  '.vowen/scripts/ai/claude-model.mts#claudeSettingsPath',
  '.vowen/scripts/ai/claude-model.mts#readClaudeModel',
  '.vowen/scripts/ai/claude-model.mts#writeClaudeModel',
  '.vowen/scripts/spend/claude-usage.mts#costUsage',
  '.vowen/scripts/spend/claude-usage.mts#leverRate',
  '.vowen/scripts/spend/claude-usage.mts#listTranscripts',
  '.vowen/scripts/spend/claude-usage.mts#projectSlugFromPath',
  '.vowen/scripts/spend/claude-usage.mts#readAccountIdentity',
  '.vowen/scripts/spend/claude-usage.mts#readBudgetConfig',
  '.vowen/scripts/spend/claude-usage.mts#renderMeterBar',
  '.vowen/scripts/spend/claude-usage.mts#renderSpendMeter',
  '.vowen/scripts/spend/claude-usage.mts#renderSpendMeterWide',
  '.vowen/scripts/spend/claude-usage.mts#scanTranscript',
  '.vowen/scripts/spend/claude-usage.mts#scanUsage',
  '.vowen/scripts/ai/codex-model.mts#codexConfigPath',
  '.vowen/scripts/ai/codex-model.mts#readCodexModel',
  '.vowen/scripts/ai/codex-model.mts#writeCodexModel',
  '.vowen/scripts/spend/codex-usage.mts#codexSessionsDir',
  '.vowen/scripts/spend/codex-usage.mts#readCodexRateLimit',
  '.vowen/scripts/ai/fireconnect/config.mts#fireconnectConfigPath',
  '.vowen/scripts/ai/fireconnect/config.mts#readFireconnectAccountId',
  '.vowen/scripts/process/fixer-lock.mts#acquireFixerLock',
  '.vowen/scripts/github/ghcr-package.mts#ghcrContainerVersionsPath',
  '.vowen/scripts/process/is-main-module.mts#isMainModule',
  '.vowen/scripts/ai/model/choices.mts#isKnownModel',
  '.vowen/scripts/ai/model/choices.mts#pickerRowsFor',
  '.vowen/scripts/ai/model/choices.mts#writeModelSelection',
  '.vowen/scripts/spend/offload-read.mts#readOffloadSpend',
  '.vowen/scripts/spend/offload.mts#opencodeDbPath',
  '.vowen/scripts/spend/offload.mts#remainingFractionFor',
  '.vowen/scripts/pack/inspect.mts#readPackEntryText',
  '.vowen/scripts/process/lifecycle.mts#installChildTeardown',
  '.vowen/scripts/process/lifecycle.mts#teardownChildren',
  '.vowen/scripts/ai/provider/models.mts#listProviderModels',
  '.vowen/scripts/git/quiescence.mts#readQuiescenceSignal',
  '.vowen/scripts/reports/url.mts#reportHref',
  '.vowen/scripts/reports/url.mts#reportsUrl',
  '.vowen/scripts/process/main/run.mts#runMain',
  '.vowen/scripts/process/main/run.mts#runMainAsync',
  '.vowen/scripts/spend/projection.mts#burnRate',
  '.vowen/scripts/spend/report/charts.mts#drillBands',
  '.vowen/scripts/spend/report/html.mts#ditherBar',
  '.vowen/scripts/spend/report/path.mts#vowenReportAssetPath',
  '.vowen/scripts/spend/report/path.mts#vowenReportAssetsDir',
  '.vowen/scripts/spend/report/path.mts#vowenReportDir',
  '.vowen/scripts/spend/report/path.mts#vowenReportPath',
  '.vowen/scripts/spend/report/path.mts#spendReportPath',
  '.vowen/scripts/ai/synthetic-quota.mts#readSyntheticQuota',
  '.vowen/scripts/archives/tar-executable.mts#tarExecutable',
  '.vowen/scripts/test-support/collection.mts#detectTestCommandRunner',
  '.vowen/scripts/apple/notarize.mts#notarizeMachO',
  '.vowen/scripts/apple/sign.mts#adHocSign',
  '.vowen/scripts/backup-branches/prune.mts#discoverBackupRefs',
  '.vowen/scripts/backup-branches/prune.mts#findUniqueContent',
  '.vowen/scripts/backup-branches/prune.mts#pruneRepo',
  '.vowen/scripts/backup-branches/prune.mts#resolveDefaultBranch',
  '.vowen/scripts/backup-branches/prune.mts#resolveHistoryRootMs',
  '.vowen/scripts/backup-branches/prune.mts#syncRemoteRefs',
  '.vowen/scripts/backup-branches/stash-git.mts#gatherStashEvidence',
  '.vowen/scripts/backup-branches/stash-git.mts#readStashArchiveRefs',
  '.vowen/scripts/backup-branches/stash-git.mts#readStashList',
  '.vowen/scripts/backup-branches/stashes.mts#sweepStashes',
  '.vowen/scripts/build/infra/lib/release-checksums/core.mts#computeFileHash',
  '.vowen/scripts/release/bump/run.mts#findVersionFlipCommit',
  '.vowen/scripts/release/bump/run.mts#invisibleSrcCommits',
  '.vowen/scripts/release/bump/run.mts#npmReleaseLane',
  '.vowen/scripts/bump/changelog-sections.mts#dropChangelogUnreleasedSections',
  '.vowen/scripts/cache/client.mts#restoreCache',
  '.vowen/scripts/cache/restore.mts#runCacheRestore',
  '.vowen/scripts/cache/save.mts#runCacheSave',
  '.vowen/scripts/cache/tar-archive.mts#buildTarCreateArgs',
  '.vowen/scripts/cache/tar-archive.mts#buildTarExtractArgs',
  '.vowen/scripts/cache/tar-archive.mts#detectCompressionMethod',
  '.vowen/scripts/cache/tar-archive.mts#tarCompressionCreateArgs',
  '.vowen/scripts/cache/tar-archive.mts#tarCompressionExtractArgs',
  '.vowen/scripts/check/action-pins-are-current.mts#closureFor',
  '.vowen/scripts/check/added-statements-are-covered.mts#findUncoveredAddedStatements',
  '.vowen/scripts/check/agent-offload-routes-are-declared.mts#agentFiles',
  '.vowen/scripts/check/catalog-pins-are-not-deprecated.mts#probeCatalogPins',
  '.vowen/scripts/check/comment-markers-are-honeypot-inert.mts#findUnknownNamespaced',
  '.vowen/scripts/check/comment-markers-are-honeypot-inert.mts#scanAll',
  '.vowen/scripts/check/design-skill-cluster-is-connected.mts#findMissingDesignSkillLinks',
  '.vowen/scripts/check/dispatch-table-is-current.mts#dispatchManifestIsCurrent',
  '.vowen/scripts/check/dispatch-table-is-current.mts#dispatchTableIsCurrent',
  '.vowen/scripts/check/docs-file-references-resolve.mts#classifyCandidates',
  '.vowen/scripts/check/endpoints-are-outside-china-jurisdiction.mts#scanEndpoints',
  '.vowen/scripts/check/entry-scripts-are-born-tested.mts#grandfatheredScripts',
  '.vowen/scripts/check/entry-scripts-are-born-tested.mts#scanUntested',
  '.vowen/scripts/check/entry-scripts-are-born-tested.mts#updateBaseline',
  '.vowen/scripts/check/entry-scripts-are-fail-soft.mts#scan',
  '.vowen/scripts/check/entry-scripts-are-self-describing.mts#scan',
  '.vowen/scripts/check/external-tools-are-declared-once.mts#findDuplicateTools',
  '.vowen/scripts/check/gh-default-repo-matches-origin.mts#applyGhDefaultRepoFix',
  '.vowen/scripts/check/gh-default-repo-matches-origin.mts#detectGhDefaultRepoGap',
  '.vowen/scripts/check/go-deps-are-soaked.mts#findGoSoakViolations',
  '.vowen/scripts/check/hook-registry-is-current.mts#staleBullets',
  '.vowen/scripts/check/hook-verdicts-are-typed.mts#grandfatheredHooks',
  '.vowen/scripts/check/hook-verdicts-are-typed.mts#scanHandTypedVerdicts',
  '.vowen/scripts/check/hook-verdicts-are-typed.mts#updateBaseline',
  '.vowen/scripts/check/long-doc-sections-are-folded.mts#findUnfoldedSections',
  '.vowen/scripts/check/memories-are-codified-at-commit.mts#memoryStoreDir',
  '.vowen/scripts/check/package-files-are-allowlisted.mts#runCheck',
  '.vowen/scripts/check/payload-importers-are-preserved.mts#readAppliedPaths',
  '.vowen/scripts/check/payload-importers-are-preserved.mts#readCommittedLockfile',
  '.vowen/scripts/check/private-packages-are-unpublishable.mts#deriveExplicitName',
  '.vowen/scripts/check/private-packages-are-unpublishable.mts#findViolations',
  '.vowen/scripts/check/public-files-are-exported.mts#collectExportTargets',
  '.vowen/scripts/check/public-files-are-exported.mts#collectPublicFiles',
  '.vowen/scripts/check/skill-system-is-coherent.mts#findSkillSystemDefects',
  '.vowen/scripts/check/submodules-are-rooted-in-upstream.mts#grandfatheredSubmodulePaths',
  '.vowen/scripts/check/submodules-are-rooted-in-upstream.mts#scanMisrootedSubmodules',
  '.vowen/scripts/check/submodules-are-rooted-in-upstream.mts#updateBaseline',
  '.vowen/scripts/check/tracked-files-are-within-size-cap.mts#scanDirectory',
  '.vowen/scripts/check/tracked-files-are-within-size-cap.mts#validateFileSizes',
  '.vowen/scripts/check/vite-is-rolldown-native.mts#esbuildAllowReason',
  '.vowen/scripts/check/webhooks-are-allowlisted.mts#hookIsAllowed',
  '.vowen/scripts/check/webhooks-are-allowlisted.mts#webhookFindings',
  '.vowen/scripts/clipboard-decode.mts#copyToClipboard',
  '.vowen/scripts/clipboard-decode.mts#main',
  '.vowen/scripts/cover/report.mts#topUncoveredBranchFiles',
  '.vowen/scripts/cover/execution.mts#countRawV8Profiles',
  '.vowen/scripts/cover/rust-lane.mts#rustupFirstEnv',
  '.vowen/scripts/estimate-ai-cost.mts#anthropicDefaultModelId',
  '.vowen/scripts/external-tools/_shared.mts#resolveManifestPaths',
  '.vowen/scripts/external-tools/add.mts#buildGithubEntry',
  '.vowen/scripts/external-tools/add.mts#buildNpmEntry',
  '.vowen/scripts/external-tools/add.mts#main',
  '.vowen/scripts/external-tools/add.mts#parseArgs',
  '.vowen/scripts/external-tools/delete.mts#main',
  '.vowen/scripts/external-tools/delete.mts#parseArgs',
  '.vowen/scripts/external-tools/edit.mts#main',
  '.vowen/scripts/external-tools/edit.mts#parseArgs',
  '.vowen/scripts/external-tools/github.mts#pickNewestSoakedRelease',
  '.vowen/scripts/external-tools/github.mts#planGithubUpdate',
  '.vowen/scripts/external-tools/install-cloned.mts#clonedToolsDir',
  '.vowen/scripts/external-tools/list.mts#main',
  '.vowen/scripts/external-tools/list.mts#parseArgs',
  '.vowen/scripts/external-tools/prune.mts#isSoakBypassStale',
  '.vowen/scripts/external-tools/prune.mts#main',
  '.vowen/scripts/external-tools/prune.mts#parseArgs',
  '.vowen/scripts/external-tools/prune.mts#planManifestPrune',
  '.vowen/scripts/external-tools/show.mts#main',
  '.vowen/scripts/external-tools/show.mts#parseArgs',
  '.vowen/scripts/external-tools/update.mts#main',
  '.vowen/scripts/external-tools/update.mts#parseArgs',
  '.vowen/scripts/external-tools/update.mts#planAllUpdates',
  '.vowen/scripts/fix.mts#main',
  '.vowen/scripts/vowen/url-action.mts#main',
  '.vowen/scripts/gen/hook-dispatch.mts#generateDispatchTableSource',
  '.vowen/scripts/gen/hook-dispatch.mts#renderDispatchTable',
  '.vowen/scripts/gen/package-exports.mts#buildBrowserField',
  '.vowen/scripts/gen/package-exports.mts#buildExportsMap',
  '.vowen/scripts/gen/package-exports.mts#isPrivatePath',
  '.vowen/scripts/gen/package-exports.mts#privatePathMatcher',
  '.vowen/scripts/go-publish.mts#runGoPublish',
  '.vowen/scripts/grant-ruleset-bypass.mts#runGh',
  '.vowen/scripts/hide-comments.mts#isBotAuthor',
  '.vowen/scripts/land.mts#main',
  '.vowen/scripts/land-work/message.mts#commitMessage',
  '.vowen/scripts/lib/api-docs/docs-artifact.mts#formatGeneratedDoc',
  '.vowen/scripts/lib/api-docs/docs-artifact.mts#isDocsArtifactEnabled',
  '.vowen/scripts/lib/catalog-diff.mts#catalogsForDowngradeCheck',
  '.vowen/scripts/lib/claude-md-trim.mts#applyClaudeMdTrim',
  '.vowen/scripts/lib/claude-md-trim.mts#trimVowenBlockToFit',
  '.vowen/scripts/lib/exports-conditions.mts#collectTypesTargets',
  '.vowen/scripts/lib/npm-version-policy.mts#isPastSoak',
  '.vowen/scripts/lib/release-anchor.mts#findVersionFlipCommit',
  '.vowen/scripts/lib/release-anchor.mts#lastReleaseTag',
  '.vowen/scripts/lib/release-anchor.mts#readCommitStream',
  '.vowen/scripts/lint/github-settings/detect.mts#detectInstalledApps',
  '.vowen/scripts/lint/github-settings/detect.mts#detectLocalShadows',
  '.vowen/scripts/lint/github-settings/detect.mts#loadCustomProperties',
  '.vowen/scripts/lint/rust.mts#buildPinnedSpawn',
  '.vowen/scripts/lint/rust.mts#readPinnedChannel',
  '.vowen/scripts/lockstep/manifest.mts#loadManifestTree',
  '.vowen/scripts/npm/auth/run.mts#buildPtyInvocation',
  '.vowen/scripts/offload/providers.mts#authenticatedProviders',
  '.vowen/scripts/offload/providers.mts#loginCommand',
  '.vowen/scripts/offload/providers.mts#modelCounts',
  '.vowen/scripts/paths.mts#findVowenConfig',
  '.vowen/scripts/paths.mts#loadVowenConfig',
  '.vowen/scripts/paths.mts#readInstalledDependencyIds',
  '.vowen/scripts/paths.mts#repoCompilesRust',
  '.vowen/scripts/github/pr/care/bots.mts#collectBotFeedback',
  '.vowen/scripts/github/pr/care/bots.mts#listReviewThreads',
  '.vowen/scripts/github/pr/care/bots.mts#minimizeComment',
  '.vowen/scripts/github/pr/care/bots.mts#replyToReviewComment',
  '.vowen/scripts/github/pr/care/bots.mts#resolveReviewThread',
  '.vowen/scripts/github/pr/care/branch.mts#fetchTrackingSha',
  '.vowen/scripts/github/pr/care/branch.mts#worktreeFor',
  '.vowen/scripts/github/pr/care/gh.mts#ghGraphql',
  '.vowen/scripts/github/pr/care/gh.mts#ghRestJson',
  '.vowen/scripts/pre-push-gate.mts#runGate',
  '.vowen/scripts/preflight.mts#main',
  '.vowen/scripts/prepare.mts#launcherIsBroken',
  '.vowen/scripts/registry/cargo/bump.mts#cargoReleaseLane',
  '.vowen/scripts/registry/cargo/bump.mts#cargoVersionManifestPath',
  '.vowen/scripts/registry/cargo/placeholder.mts#assemblePlaceholderDir',
  '.vowen/scripts/registry/cargo/placeholder.mts#resolveCratesToken',
  '.vowen/scripts/registry/cargo/shared.mts#readCargoPackage',
  '.vowen/scripts/registry/cargo/shared.mts#readPublishableCargoPackages',
  '.vowen/scripts/registry/gh-auth.mts#ghAuthProblems',
  '.vowen/scripts/registry/npm/bump.mts#resolveBumpScript',
  '.vowen/scripts/registry/npm/settings/org-web.mts#sendOrgInvite',
  '.vowen/scripts/registry/npm/pinned-npm.mts#pinnedNpmCandidates',
  '.vowen/scripts/registry/npm/placeholder.mts#assemblePlaceholderDir',
  '.vowen/scripts/registry/npm/registry.mts#cacheBustedRead',
  '.vowen/scripts/registry/npm/shared.mts#readPackageJson',
  '.vowen/scripts/registry/npm/staged-browser-parse.mts#parseStagedPayload',
  '.vowen/scripts/registry/npm/threat-scan.mts#collectThreatFailures',
  '.vowen/scripts/registry/npm/settings/trust.mts#isPtyAllocationFailure',
  '.vowen/scripts/registry/shared.mts#formatApproveHandoff',
  '.vowen/scripts/registry/shared.mts#logApproveHandoff',
  '.vowen/scripts/registry/vowen-oauth.mts#discoverAuthServer',
  '.vowen/scripts/registry/publish-date.mts#fetchPackagePublishDate',
  '.vowen/scripts/researching-recency/lib/dedupe.mts#dedupeItems',
  '.vowen/scripts/researching-recency/lib/dedupe.mts#getNgrams',
  '.vowen/scripts/researching-recency/lib/plan.mts#defaultPlan',
  '.vowen/scripts/researching-recency/lib/relevance.mts#tokenOverlapRelevance',
  '.vowen/scripts/researching-recency/lib/signals.mts#freshness',
  '.vowen/scripts/researching-recency/lib/signals.mts#recencyScore',
  '.vowen/scripts/scanning-vulns/lib/collate.mts#lowConfidenceCount',
  '.vowen/scripts/serve/reports.mts#isServerUp',
  '.vowen/scripts/setup/index.mts#run',
  '.vowen/scripts/soak/rules.mts#excludeEntryMatches',
  '.vowen/scripts/spend/forecast.mts#writeAllowance',
  '.vowen/scripts/sync/oxlint-rules.mts#formatViaOxfmt',
  '.vowen/scripts/test-runner/git-files.mts#gitFiles',
  '.vowen/scripts/update/go.mts#fetchVersionTimeWithFallback',
  '.vowen/scripts/update/node.mts#main',
  '.vowen/scripts/util/multi-package-publish-verify.mts#extractVersionFromTag',
  '.vowen/scripts/util/multi-package-publish-verify.mts#verifyAttestation',
  '.vowen/scripts/util/parse-args.mts#getPositionalArgs',
  '.vowen/scripts/util/parse-args.mts#hasFlag',
  '.vowen/scripts/util/run-command.mts#waitForStdioFlush',
  '.vowen/scripts/vendor-actions.mts#isSoaked',
  '.vowen/scripts/whose-work.mts#main',
  'scripts/repo/_shared/oci-registry.mts#buildDescriptor',
  'scripts/repo/anti-vowen-tooling.mts#antiVowenDeps',
  'scripts/repo/bundle-release.mts#deriveTag',
  'scripts/repo/bundle-release.mts#main',
  'scripts/repo/check/categorical-prose-bans-are-live.mts#main',
  'scripts/repo/check/vowen-has-no-vowen-only-refs.mts#findVowenRefs',
  'scripts/repo/check/vowen-has-no-vowen-only-refs.mts#scanFile',
  'scripts/repo/check/vowen-has-no-vowen-only-refs.mts#scanTemplateBase',
  'scripts/repo/check/pbcopy-handler-is-copy-only.mts#main',
  'scripts/repo/check/scripts-have-unit-tests.mts#untestedScripts',
  'scripts/repo/constants/sync-targets.mts#resolveTargetCategories',
  'scripts/repo/constants/sync-targets.mts#resolveTargetLeaves',
  'scripts/repo/gen/animate.mts#onPlate',
  'scripts/repo/gen/bootstrap/src/ghcr-fetch.mts#fetchBlob',
  'scripts/repo/gen/bootstrap/src/ghcr-fetch.mts#fetchOciManifest',
  'scripts/repo/gen/bootstrap/src/ghcr-fetch.mts#getGhcrToken',
  'scripts/repo/gen/showcase.mts#lightDarkGlow',
  'scripts/repo/gen/vowen-icon-render.mts#rasterize',
  'scripts/repo/onboard/contract.mts#greenVerdict',
  'scripts/repo/onboard/contract.mts#precedingStageIds',
  'scripts/repo/onboard/contract.mts#unmetReadinessStages',
  'scripts/repo/onboard/stage/scaffold.mts#scaffoldBackupTarballPath',
  'scripts/repo/onboarding-preflight/types.mts#formatGateLine',
  'scripts/repo/publish-bundle/fetcher-stamp.mts#fetcherManifestHashes',
  'scripts/repo/publish-bundle/manifest-tombstones.mts#movedManifestPaths',
  'scripts/repo/publish-bundle/manifest-tombstones.mts#removedManifestPaths',
  'scripts/repo/reviewing-team-prs/lib/voice.mts#readVoiceMemo',
  'scripts/repo/run-skill-vowen.mts#buildLogDir',
  'scripts/repo/run-skill-vowen.mts#runSkillInRepo',
  'scripts/repo/setup/pbcopy-handler.mts#appletSource',
  'scripts/repo/setup/pbcopy-handler.mts#bundlePath',
  'scripts/repo/setup/pbcopy-handler.mts#decoderPath',
  'scripts/repo/setup/pbcopy-handler.mts#installedSource',
  'scripts/repo/setup/pbcopy-handler.mts#main',
  'scripts/repo/sync-vowen-about.mts#buildGhEditArgs',
  'scripts/repo/sync-vowen-about.mts#buildGhViewArgs',
  'scripts/repo/sync-vowen-about.mts#ghAbout',
  'scripts/repo/sync-vowen-about.mts#ghSetAbout',
  'scripts/repo/commit-sync/_shared/tree-hash.mts#hashTree',
  'scripts/repo/commit-sync/conditional-triggers.mts#activeConditionalLayers',
  'scripts/repo/commit-sync/dir-mirror-skip.mts#dirMirrorSkipPredicate',
  'scripts/repo/commit-sync/splice-patched-dependencies.mts#splicePatchedDependenciesEntry',
  'scripts/repo/commit-sync/template-layers.mts#allLayerDirs',
  'scripts/repo/commit-sync/template-layers.mts#conditionalLayerFor',
  'scripts/repo/commit-sync/template-layers.mts#existsInAnyLayer',
  'scripts/repo/user-global/vowen-dispatch.mts#repoOwnsHook',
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
      'vowen:check',
      `Trailing params are options objects — ${scanned} script file(s) checked.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that trailing optional params are options objects, not dangling scalars',
  help: `Usage: node .vowen/scripts/check/options-objects-are-last.mts [flags]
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

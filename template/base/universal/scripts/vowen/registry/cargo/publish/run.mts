/*
 * @file Keel-canonical crates.io publish runner. Cargo has no staging API;
 *   tag the committed release source, publish through crates.io Trusted
 *   Publishing, verify the uploaded archive, then create the GitHub release.
 *   crates.io publishing is PERMANENT: a version can only be yanked, never
 *   re-published or overwritten.
 *
 *   This file is the thin entry: arg parsing + mode dispatch. The implementation
 *   lives under `registry/`, organized in registry tiers alongside npm: the
 *   agnostic core (`registry/shared.mts` — spawn/git/JSON helpers,
 *   `release/pipeline/reconcile/run.mts` — git tag + GitHub release) and the cargo tier
 *   (`registry/cargo/` — metadata resolution, crates.io reads, publishing,
 *   and the bump step).
 */

import {
  getScriptArgs,
  writeScriptStdout,
} from '../../../process/script-output.mts'
import process from 'node:process'

import { parseArgs } from 'node:util'

import { runFinalize } from '../../cargo/finalize.mts'
import { assertGhAuth } from '../../gh-auth.mts'
import { replaceCargoVersion, runBump } from '../../cargo/bump.mts'
import {
  crateNameStatus,
  fetchPublishedVersion,
  isAlreadyPublished,
} from '../../cargo/registry.mts'
import {
  cratePath,
  crateSha256,
  readPublishableCargoPackages,
  readCargoPackage,
} from '../../cargo/shared.mts'
import {
  currentHeadSha,
  packCrate,
  packCrateAssets,
  runDirect,
} from '../../cargo/crate.mts'
import { promoteReleaseBranch } from '../../release-branch.mts'
import {
  ensureTag,
  ensureTagAndRelease,
} from '../../../release/pipeline/reconcile/run.mts'
import { resolveTagCommitSha } from '../../pin-readme.mts'
import { extractChangelogSection } from '../../../release/github/reconcile.mts'
import { logger, rootPath } from '../../shared.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export {
  crateNameStatus,
  cratePath,
  crateSha256,
  ensureTagAndRelease,
  extractChangelogSection,
  fetchPublishedVersion,
  isAlreadyPublished,
  packCrate,
  packCrateAssets,
  readPublishableCargoPackages,
  readCargoPackage,
  replaceCargoVersion,
}

function resolveCargoNightlyVersion(values: {
  bump?: unknown | undefined
  'nightly-version'?: unknown | undefined
  'release-as'?: unknown | undefined
}): string | undefined {
  const version = values['nightly-version']
  if (typeof version !== 'string') {
    return undefined
  }
  if (!values.bump || values['release-as']) {
    throw new Error(
      'Cargo nightly requires --bump and no --release-as. Where: cargo:publish. Fix: use the planned nightly target with --bump.',
    )
  }
  return version
}

export async function main(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      bump: { default: false, type: 'boolean' },
      direct: { default: false, type: 'boolean' },
      'defer-finalization': { default: false, type: 'boolean' },
      'dry-run': { default: false, type: 'boolean' },
      finalize: { default: false, type: 'boolean' },
      'nightly-version': { type: 'string' },
      'list-packages': { default: false, type: 'boolean' },
      package: { type: 'string' },
      'release-as': { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })

  if (values['list-packages']) {
    const packages = await readPublishableCargoPackages()
    writeScriptStdout(
      packages.map(pkg => `${pkg.name}\t${pkg.version}`).join('\n') + '\n',
    )
    return
  }

  const modes = [values['direct'], values['finalize']].filter(Boolean).length
  if (modes > 1) {
    logger.fail('Pass only one of --direct or --finalize.')
    process.exitCode = 1
    return
  }
  const mode = values['finalize'] ? 'finalize' : 'direct'

  if (
    (values['finalize'] &&
      (values['bump'] || values['dry-run'] || values['defer-finalization'])) ||
    (values['defer-finalization'] && values['dry-run'])
  ) {
    logger.fail(
      '--finalize cannot be combined with --bump, --dry-run, or --defer-finalization; --defer-finalization cannot be combined with --dry-run.',
    )
    process.exitCode = 1
    return
  }

  // Every publish flow tags, releases, or dispatches before it reaches a
  // registry, so the gh state is a precondition — checked AFTER the pure
  // input validation, so a flag mistake refuses without demanding a login.
  // The release-app mint preflighted the installation grant before it minted; a
  // repo-object push flag false-negatives for app installation tokens.
  assertGhAuth({
    appGrantVerified: getEnvValue('GH_APP_GRANT_VERIFIED') === 'true',
    flow: 'publish:cargo',
    requiredScopes: [],
  })

  const dryRun = !!values['dry-run']
  const packageName =
    typeof values['package'] === 'string' ? values['package'] : undefined
  const releaseAs =
    typeof values['release-as'] === 'string' ? values['release-as'] : undefined
  const nightlyVersion = resolveCargoNightlyVersion(values)
  // A dry-run must not create a signed release branch or change remote state.
  // The signed version commit lands and is tagged before upload. A failed
  // upload burns that tag and version; the next run derives a new version.
  const bumpResult =
    values['bump'] && !dryRun
      ? await runBump({ nightlyVersion, packageName, releaseAs })
      : undefined
  try {
    if (mode === 'finalize') {
      await runFinalize({ packageName })
      return
    }

    const pkg = await readCargoPackage(packageName)
    const tagCommit = await resolveTagCommitSha(rootPath, `v${pkg.version}`)
    const alreadyPublished = await isAlreadyPublished(pkg.name, pkg.version)
    if (tagCommit && !alreadyPublished) {
      throw new Error(
        `Cargo release version ${pkg.version} is already tagged but absent from crates.io. That version is burned. Fix: bump Cargo.toml and the changelog to a new version, commit it, then publish the new tag.`,
      )
    }

    if (bumpResult) {
      await promoteReleaseBranch(bumpResult.releaseBranch, bumpResult.sha)
    }

    if (!dryRun) {
      const sourceSha = await currentHeadSha()
      if (!(await ensureTag({ version: pkg.version }, { commit: sourceSha }))) {
        throw new Error(
          `Could not create or verify Cargo release tag v${pkg.version} at ${sourceSha}. Fix: resolve the tag conflict before publishing.`,
        )
      }
    }

    await runDirect({
      deferFinalization: !!values['defer-finalization'],
      dryRun,
      packageName,
    })
  } catch (e) {
    // The signed version commit and tag are already on the default branch
    // before upload. A failed Cargo publish burns that version; a new attempt
    // must use a new version and tag.
    if (bumpResult) {
      logger.warn(
        `[cargo bump] ${bumpResult.sha} is committed on ${bumpResult.releaseBranch.env.mainBranch}; the tagged version remains reserved.`,
      )
    }
    throw e
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'tags the release source, publishes directly to crates.io with Trusted Publishing, then creates the GitHub release',
  help: `Usage: node scripts/vowen/registry/cargo/publish/run.mts [--dry-run] [--defer-finalization] [--finalize] [--bump] [--package <name>]
  (default → publish directly through crates.io Trusted Publishing)

  --dry-run            run cargo publish --dry-run; no registry writes
  --defer-finalization publish the crate and leave GitHub release creation for --finalize
  --finalize           verify the exact published archive and create the GitHub release
  --direct             explicit direct publish
  --package <name>     select one crate in a multi-crate workspace
  --list-packages      print publishable workspace crate names and versions as TSV
  --bump               CI: bump version + CHANGELOG, commit via the release App (signed), then run the chosen mode
  --release-as <lvl>   force bump level major|minor|patch (with --bump)
  --nightly-version <version> planned one-crate prerelease target (with --bump)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

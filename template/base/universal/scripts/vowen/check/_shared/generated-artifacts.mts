/*
 * @file The registry of GENERATED artifacts and the generator that renders
 *   each one. `generated-artifacts-are-current.mts` reads this to prove every
 *   committed artifact still matches what its generator produces today.
 *
 *   A generated file that drifts from its source fails silently and stays
 *   wrong. `keel-files.json` carried `"tracked": false` for the four
 *   `assets/vowen/*.svg` while `bundle.json`, its own source, declared
 *   `"tracked": true` — nobody re-ran the generator after that declaration
 *   landed. GitHub reads a README's brand and social SVGs from the committed
 *   tree at rest, so the stale flag rendered them as broken images in every
 *   member, and no gate said a word.
 *
 *   Three artifacts had a bespoke `*-is-current` guard each. Every other
 *   generator in the keel could go stale unobserved. One registry closes the
 *   class: adding a generator here is one entry, not a fourth bespoke check.
 *
 *   Tiers. `keel` entries render from commit-cascade sources that only
 *   the keel carries, so the gate skips them in a member checkout.
 *   `keel` entries ship everywhere and are checked in every tree.
 */

/**
 * Where an artifact's generator sources live, which decides where the gate
 * can meaningfully run it.
 */
export type ArtifactTier = 'keel' | 'keel'

export interface GeneratedArtifact {
  /**
   * Stable slug, used in gate output and to target a single entry.
   */
  readonly id: string
  /**
   * Repo-relative path to the generator, run with no arguments.
   */
  readonly script: string
  /**
   * Repo-relative paths the generator writes.
   */
  readonly outputs: readonly string[]
  readonly tier: ArtifactTier
  /**
   * Why this artifact going stale matters, quoted in the failure.
   */
  readonly consequence: string
}

export const GENERATED_ARTIFACTS: readonly GeneratedArtifact[] = [
  {
    consequence:
      'the setup actions would run a stale release resolver and lose the catalog-bound URL and integrity contract',
    id: 'action-shared-resolver',
    outputs: [
      '.github/actions/vowen/_shared/resolve-external-tool-asset.generated.mjs',
      '.github/actions/vowen/setup/external-tools.generated.json',
    ],
    script: 'scripts/repo/gen/action-shared.mts',
    tier: 'keel',
  },
  {
    consequence:
      'the dogfood lint scope reads a stale exclude list, so a file refactored back under the cap stays excluded and its rules go unenforced',
    id: 'dogfood-oxlint-config',
    outputs: ['.config/repo/oxlintrc.dogfood.json'],
    script: 'scripts/repo/gen/dogfood-oxlint-config.mts',
    tier: 'keel',
  },
  {
    consequence:
      'the ownership registry, the dep-0 installer, and both tracked-surface guards read a stale set, so a member commits the wrong files',
    id: 'keel-files',
    outputs: ['scripts/repo/commit-cascade/manifest/keel-files.json'],
    script: 'scripts/repo/commit-cascade/manifest/emit-keel-files.mts',
    tier: 'keel',
  },
  {
    consequence:
      'the dep-0 installer and the two tracked-surface guards derive their expectation from this surface, so a missing entry is invisible to them',
    id: 'github-tracked-surface',
    outputs: [
      'template/base/universal/scripts/vowen/github/tracked-surface.mts',
    ],
    script: 'scripts/repo/commit-cascade/manifest/emit-tracked-surface.mts',
    tier: 'keel',
  },
]

/**
 * The entries the gate can run in this tree.
 *
 * A member checkout carries no `scripts/repo/commit-cascade`, so a
 * keel entry there would fail on a missing generator rather than on
 * real staleness. Skipping is correct, not lenient: the keel gates
 * those artifacts before they ever reach a member.
 */
export function artifactsForTier(
  isKeel: boolean,
): readonly GeneratedArtifact[] {
  return isKeel
    ? GENERATED_ARTIFACTS
    : GENERATED_ARTIFACTS.filter(a => a.tier === 'keel')
}

/**
 * Look one entry up by slug, for a gate run narrowed to a single artifact.
 */
export function findGeneratedArtifact(
  id: string,
): GeneratedArtifact | undefined {
  return GENERATED_ARTIFACTS.find(a => a.id === id)
}

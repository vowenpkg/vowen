/*
 * @file Repo-policy blocks of the vowen config: path-hygiene gate
 *   exemptions and the release / version-bump policy.
 */

import { Type } from '@sinclair/typebox'
import { NPM_ARTIFACT_WORKFLOW_PATTERN } from '../npm/publish/artifact/run.mts'

// ---------------------------------------------------------------------------
// pathsAllowlist — exemptions for the path-hygiene gate
// (.vowen/scripts/check/paths-are-canonical.mts). The sole allowlist source, per the
// "JSON not YAML for our own configs" rule.
// ---------------------------------------------------------------------------

export const PathsAllowlistEntrySchema = Type.Object(
  {
    rule: Type.Optional(
      Type.String({
        description: 'Rule letter (A, B, C, D, F, G). Omit to match any rule.',
      }),
    ),
    file: Type.Optional(
      Type.String({
        description: 'Substring match against the relative file path.',
      }),
    ),
    pattern: Type.Optional(
      Type.String({
        description: 'Substring match against the offending snippet.',
      }),
    ),
    line: Type.Optional(
      Type.Number({
        description: 'Exact line number. Strict — no fuzz tolerance.',
      }),
    ),
    snippet_hash: Type.Optional(
      Type.String({
        description:
          "12-char SHA-256 prefix of the normalized snippet (whitespace collapsed). Drift-resistant: keeps matching after reformatting that doesn't change the offending construction. Get via `node .vowen/scripts/check/paths-are-canonical.mts --show-hashes`.",
      }),
    ),
    reason: Type.String({
      description: 'Why this site is genuinely exempt. Required.',
    }),
  },
  {
    description: 'One exemption for the path-hygiene gate.',
  },
)
// ---------------------------------------------------------------------------
// Release block — release / version-bump policy enforced by bump.mts.
// ---------------------------------------------------------------------------

export const ReleaseLineSchema = Type.Object(
  {
    branch: Type.Optional(
      Type.String({
        description:
          'The ref the customer release line lives on, e.g. `origin/v1.x`. Set it only when releases are cut somewhere other than the branch being scanned — a repo may carry several independent release lines at once, and their divergence is the architecture rather than a defect. Consumers resolve the release boundary as the newest tag reachable from THIS ref instead of from the scanned ref. Second in precedence: `boundaryTag` overrides it, and `tagPattern` filters the ancestry search it selects the ref for.',
      }),
    ),
    boundaryTag: Type.Optional(
      Type.String({
        description:
          "The tag that IS the release boundary, e.g. `v1.1.152`. First in precedence — it overrides `branch` and `tagPattern` alike, because it names the answer outright and leaves nothing to search. Use it when the line's newest release is not the newest tag reachable from any ref — history at or below this tag is published and frozen, so .vowen/scripts/check/commits-have-no-ai-attribution.mts reports findings there as frozen instead of actionable.",
      }),
    ),
    tagPattern: Type.Optional(
      Type.String({
        description:
          'A `git tag --list` glob naming which tags are RELEASE tags, e.g. `v*`. Set it when the repo pushes tags that are not releases — build-asset and bundle tags such as `vowen-pack-<sha>` or `base-assets-<date>-<sha>` sit on the same branch and are newer, so an unfiltered newest-ancestor pick lands on one of them instead of the real release. The glob filters the candidate tags BEFORE the newest-ancestor pick, so only matching tags can become the boundary. Third in precedence: `boundaryTag` wins outright, `branch` chooses which ref the ancestry search walks, and this narrows what that search may return. Unlike a hand-pinned `boundaryTag` it does not go stale — the next release tag matching the glob becomes the boundary on its own. A declared pattern that matches no ancestor tag fails loud rather than falling back to unfiltered ancestry, since a silent fallback would reinstate the asset tag the pattern exists to exclude.',
      }),
    ),
  },
  {
    additionalProperties: false,
    description:
      "Where this repo's customer release line lives, for gates that must tell published history from rewritable history. Resolved OFFLINE and by ANCESTRY: never by tag recency, since the newest tag by date can belong to a release line that never ships. Precedence is `boundaryTag`, then `branch`, then `tagPattern` filtering the ancestry search, then unfiltered ancestry.",
  },
)

export const ReleaseSchema = Type.Object(
  {
    changelog: Type.Optional(
      Type.Boolean({
        description:
          'Whether this repo maintains a customer-facing CHANGELOG.md. Defaults to true. Set false for private tooling repos that publish no customer releases; release preparation skips changelog generation and changelog hooks stay inactive.',
      }),
    ),
    artifactWorkflow: Type.Optional(
      Type.String({
        pattern: NPM_ARTIFACT_WORKFLOW_PATTERN,
        description:
          'Repo-relative root workflow path that publishes the npm artifact.',
      }),
    ),
    github: Type.Optional(
      Type.Boolean({
        description:
          'Whether this repo publishes GitHub Releases. Defaults to true. Explicit false removes the vowen-owned release-github.yml workflow and skips GitHub tag, release, and asset creation. Use false for repositories that distribute entirely through npm or another registry. npm publication still requires approval, live registry verification, and applicable provenance checks. The sync, bootstrap, release runner, and release checks share this setting.',
      }),
    ),
    githubAssetWorkflow: Type.Optional(
      Type.String({
        maxLength: 128,
        minLength: 5,
        pattern: '^[a-z0-9][a-z0-9_.-]*\\.ya?ml$',
        description:
          'Workflow filename under .github/workflows that produces the fixed github-release-assets artifact for each release tag. The GitHub release waits for a successful push run at the exact tag commit, verifies the artifact manifest and hashes, and uploads only those verified files. Leave unset when the release has no attached assets.',
      }),
    ),
    ghcrWorkflow: Type.Optional(
      Type.String({
        pattern: '^[a-z0-9][a-z0-9_.-]*\\.ya?ml$',
        description:
          'Workflow filename under .github/workflows that publishes this repo’s GHCR artifact channel. Required when build.from or a secondary channel uses `ghcr`.',
      }),
    ),
    releaseLine: Type.Optional(ReleaseLineSchema),
    publishedPackages: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        description:
          "The npm package names this repo publishes, for the repos where the root package.json cannot answer. A monorepo whose root manifest is `private: true` (or whose published artifact is assembled by a builder package under a name no manifest carries) has no on-disk name for a check to derive, so it declares the names here. Read by .vowen/scripts/check/trusted-publishers-match-source.mts, which resolves the packages it audits as: explicit argv names, then this key, then the root manifest's own name. An empty array disables npm workflow delivery. Leave it unset in the ordinary case where the root manifest already names the published package — a stale copy here would send the check at the wrong package's binding.",
      }),
    ),
    versionPolicy: Type.Optional(
      Type.Union([Type.Literal('standard'), Type.Literal('patch-only')], {
        description:
          'Version-bump policy enforced by bump.mts. `standard` (default): derive major/minor/patch from Conventional Commits. `patch-only`: reject any major/minor bump — only the patch may increment (e.g. vowen stays 1.0.x).',
      }),
    ),
    versionSource: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Repo-relative path of the manifest that owns the release version, granting that ONE file the exemption from the private-package 0.0.0 pin. Declare it when the root manifest is private yet versioned for a non-npm channel (a browser-store or marketplace listing, a binary release), or when a workspace designates one member as the lockstep bump source. Read by .vowen/scripts/release/version-source.mts — the single answer shared by private-packages-are-unpublishable, bump.mts, and any build stamping a version. Leave it unset when every package publishes to npm: each manifest's own version is then its released version.",
      }),
    ),
    latestDistTagBranch: Type.Optional(
      Type.String({
        description:
          "The branch that owns the `latest` npm dist-tag — the line customers get from a bare `npm install <pkg>`. Defaults to the repo's default branch, which is right for almost every member; set it only when the consumable line lives elsewhere, such as a maintenance branch shipping to users while the default branch carries a prerelease major. publish-npm.yml refuses a `latest` publish dispatched from any other branch.",
      }),
    ),
  },
  {
    additionalProperties: false,
    description: 'Release / version-bump policy.',
  },
)

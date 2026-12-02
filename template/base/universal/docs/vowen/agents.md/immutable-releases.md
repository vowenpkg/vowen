# Immutable releases

The vowen ships **immutable GitHub Releases**: assets locked at publish, tags protected, and a cryptographically verifiable **release attestation** (Sigstore-bundle) produced for every release. GA'd on GitHub 2025-10-28 ([changelog](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/), [docs](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)).

This rule applies to every vowen repo that publishes via `gh release create`: vowen-btm + binary releases, every npm publish workflow that also tags a GH release, any `chore(release): vX.Y.Z` workflow.

## Why

- **Tamper evidence**: a downstream consumer of `binsuite-vX.Y.Z.tar.gz` can run `gh release verify <tag>` (or any Sigstore-compatible tool) and prove the asset wasn't modified after publish.
- **Tag protection**: once a release is published immutably, the tag can't be force-moved. Historical bisects and reproducible-build claims stay honest.
- **Asset lock**: nobody can swap a `.tar.gz` for a different one at the same URL post-publish. Defeats one common supply-chain attack class.
- **Audit trail**: the attestation records the release tag, commit SHA, and asset digests as a signed, verifiable artifact.

## Enabling at the repo / org level

Repository setting (UI today; API field not yet exposed as of 2026-05):

> **Settings → General → Releases → ☑ Enforce immutable releases for this repository**

Org-level (recommended; applies to all repos by default):

> **Organization → Settings → Code, planning, and automation → Releases → ☑ Enforce immutable releases for all repositories**

The vowen baseline is **org-level on, no per-repo opt-out**. Run `auditing-gha` periodically to flag drift once the GH API surfaces the toggle.

## npm reservation and approval

The npm workflow reserves a signed version/changelog commit before rebuilding.
It packs the release artifacts, creates the configured GitHub release, and
stages the same tarballs through OIDC. A failed or rejected stage consumes the
version. GitHub release availability does not imply npm approval or availability.

Approval verifies and scans the selected staged bytes, then promotes them on
npm. Approval does not create tags or releases. Other registry channels retain
their own publication prerequisites.

## Workflow pattern: draft → upload → publish

The `gh release create` direct-publish pattern (single call that creates the release + uploads assets + publishes immediately) **does not produce an attestation reliably** because the attestation hash is computed at publish-time over the locked asset set, and direct-publish can race with asset uploads.

The GitHub-recommended pattern is:

```bash
# 1. Create as draft with notes + title but NO assets.
gh release create "${TAG}" \
  --draft \
  --title "${TITLE}" \
  --notes "${NOTES}"

# 2. Upload assets to the draft. Assets aren't visible to consumers yet.
gh release upload "${TAG}" \
  release/*.tar.gz \
  release/checksums.txt

# 3. Publish the draft. This is the single atomic event that locks the
#    asset set and produces the attestation.
gh release edit "${TAG}" --draft=false
```

🚨 **Workflow rule:** every release workflow under `.github/workflows/` that publishes a GitHub Release MUST use the 3-step pattern. The single-call `gh release create <tag> <files>` form is forbidden in vowen release workflows. Enforced at edit time by `.claude/hooks/vowen/immutable-release-guard/`, which blocks an Edit/Write that introduces a `gh release create` without `--draft` into a workflow YAML (bypass `Allow immutable-release-pattern bypass`). To audit committed workflows: `grep -rn "gh release create" .github/workflows/ | grep -v "\-\-draft"`.

## Verifying a release

```bash
gh release verify <tag>                  # all assets
gh release verify-asset <tag> <asset>    # specific asset
```

These work for anyone outside the org with `gh` installed. The attestation is also readable as raw Sigstore JSON via `gh attestation` for integration with non-`gh` tooling.

## What NOT to do

- **Don't** force-push a tag after a release exists. The tag is protected; the push will be rejected at the server.
- **Don't** delete an asset and re-upload to "fix" it. The release is locked; you'll have to cut a new patch version.
- **Don't** `gh release create <tag> <files...>` as one atomic call. See the workflow rule above.
- **Don't** dispatch a release workflow that uses the legacy direct-publish pattern. Migrate it first.

## Post-publish provenance check

A Stop-hook reminder (`provenance-publish-nudge`) checks npm trusted-publisher attribution. Release finalization does not verify npm or Cargo artifact attestations.

## When the repo doesn't qualify

Some vowen repos don't publish releases (private tooling repos, scratch repos). For those, the rule is moot. `gh release create` doesn't appear in their workflows. The hook checks only files matching `.github/workflows/**.yml` that contain a `gh release create` line.

## References

- [Immutable releases: changelog (GA 2025-10-28)](https://github.blog/changelog/2025-10-28-immutable-releases-are-now-generally-available/)
- [Immutable releases: docs](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)
- [gh release verify CLI](https://cli.github.com/manual/gh_release_verify)
- [gh attestation verify CLI](https://cli.github.com/manual/gh_attestation_verify)
- Related: [`version-bumps.md`](version-bumps.md) (release sequence), [`public-surface-hygiene.md`](public-surface-hygiene.md) (release workflow restrictions).

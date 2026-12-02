# Version bumps

## Release gate scope

Release gates cover source identity, build and runtime tests, packed artifact
contents, registry approval, and the public artifact. The version commit and
its changelog are tagged before registry publication. Lint,
formatting, coverage, naming and documentation style checks,
workstation TLS diagnostics, and organization-wide secret inventories run as
follow-up reports. They do not block package publication. Keep exact source and
tag identity, artifact digests, staged-byte integrity, version-burn, and
authorization checks required. npm and Cargo attestations may be generated, but
their verification does not block publication or release finalization.
The version-bump-order-guard checks only bump-file bundling and tag ordering.
The removed quality gates are recorded in [`release-gate-removal-log.md`](release-gate-removal-log.md).

## Stage approval

Before approval, verify that the npm stage matches the reserved source and recorded tarball digest. Then approve that exact stage with `pnpm stage approve <stage-id>` and npm's attended proof of presence. The current scan API does not inspect package contents, so publication does not depend on a staged scan. Add a first-party package-content scan when its public API is available.

## npm release policy

The protected `vowen-release-ledger` branch records each npm package version independently of local journals and release tags.
Publication setup creates this branch and its protection once. CI verifies that protection before any registry write.
Use `pnpm run npm:release-record --name <package> --version <version> --abandon --reason <reason>` to abandon a release.
The command records the terminal state before rejecting matching stages. Cleanup retries cannot make that version eligible again.
Approval authorization binds one source, stage, and digest. Once authorized, it can only resume that approval or record publication.
Abandonment cannot race an authorized approval. A late upload after abandonment remains cleanup-only.
Record history is validated on every read; removing or restoring a record cannot erase its terminal state.

Run the package's canonical publishing script from `package.json` to start a
remote release. For the standard npm pipeline, use `pnpm run publish:npm`; do
not replace it with a direct `gh workflow run` or Vowen MCP call. The script
dispatches `publish-npm.yml` and preserves its reservation, resume, staging,
and approval contract. Use `gh` to inspect workflow runs and logs. Follow
the script's documented recovery path when it calls for a specific run to be
dispatched again. CI selects the version, generates the release changelog, and
uses the PR App to sign the reservation commit and open a PR. Review and merge
that PR, then continue the existing script process. If it stopped, rerun
`pnpm run publish:npm`; it resumes the journal and dispatches the workflow with
the required inputs. The workflow rebuilds from the merged source, creates the
immutable version tag before packaging, and stages those exact artifacts on
npm. It creates the GitHub release only after npm makes the staged bytes public
and the coordinator verifies the public tarball against staged digests and
confirms the tag. Registry attestation verification is not a release gate. The
Release App handles Actions and release operations.
No `--staged` or `--bump` flag is needed. Do not prepare a release by editing
package versions or writing a pending release section in `CHANGELOG.md`.

For a single root npm package, use
`pnpm run release:hint --version 0.2.2-prerelease` only when the user names an
exact target. The command preserves other manifest fields and does not publish
or tag. Commit the hint before dispatching the release pipeline. Workspace and
redirected layouts require their release preparation pipeline.

The default bump is minor. A committed `X.Y.Z-prerelease` manifest hint names
the exact stable version and is the only way to advance the major version.
When configured example-org/odai assistance is available, it may choose patch or
minor and contribute release notes. Invalid, unavailable, or major suggestions
fall back to minor and deterministic notes. The release pipeline owns the
pending changelog section. Do not write it by hand or add release notes during
publish preparation.

An auth, approval, or finalization failure may resume the same
reservation when the source commit and staged bytes are unchanged. Keep the
same journal and stage binding. Do not rebuild or replace staged bytes
under that version. If you abandon the release or need different source bytes,
keep the reserved version burned and start a new release at the next version.
Never roll back or reuse a reservation. Do not fill version gaps or republish
unpublished versions.

Use npm and pnpm CLI operations first when they support the task. Use the
provider's bounded Browse task only when the CLI cannot perform the operation,
such as trusted-publisher form updates. A browser flow must not bypass source
policy or staged-byte verification.

`pnpm run npm:approve` only promotes integrity-verified npm staging
entries. It creates no Git tags or GitHub releases. Rejected entries remain
unpublished; their release numbers remain consumed. There is no reconciliation
workflow or reconciliation CLI mode for npm.

After the command observes successful staging, `pnpm run publish:npm` saves
the exact stage and registers a user service, then returns. The supervised
continuation validates staged bytes, requests npm approval, and verifies
public bytes before release finalization.
An authentication pause stops the service and records one resume instruction.
Run `pnpm run npm:auth`, then `pnpm run publish:npm` in the same checkout to
resume that stage. If the caller stops before observing upload completion,
rerun the same command to recover through its existing journal. An approval
failure leaves the stage pending; retrying does not create a new reservation
or discard the stage.
Temporary failures use bounded retries with a persisted attempt count and delay.
The retry loop never repeats a reservation or upload.
An interrupted or blocked publish remains incomplete until registry and release verification pass.

The publish wrapper dispatches the protected real-release flow. Packing and
validation run before upload, and the publish environment gates the registry
write.

Required publication checks and non-blocking quality follow-ups are defined in
[`ci-required-vs-follow-up.md`](ci-required-vs-follow-up.md). Lint, formatting,
coverage and documentation consistency run outside
the package publication gate.

## Changelog contents

The release pipeline generates notes from the reserved release range and owns
the pending release section. Do not hand-write that section or edit the package
version during publish preparation. The generator handles existing
`[Unreleased]` input and validated odai summaries. Anchor later releases on the
latest reserved version, including reservations that never became public on npm.

## Other channels

Cargo and Go use their channel-specific publication commands and prerequisites.
Cargo commits and tags its version/changelog before direct crates.io publication.
The GitHub release follows the successful upload and digest check. Cargo has no
staging or approval step.
Use each member's declared distribution channels to select the workflow.

## Apple binary signing

Public macOS binaries are signed in the producing repository's GitHub Actions workflow.
That repository needs access to the Apple signing secrets before its signing job can run.
Vowen supplies shared tooling; its own secret access does not grant access to another repository.
Local development and attended Touch ID checks do not require the distribution private key.

Apple account identifiers are public inputs declared in `.vowen/scripts/github/ci/variables.json`.
GitHub Actions reads them through `vars.APPLE_ID` and `vars.APPLE_TEAM_ID`.
The signing identity must match the configured Apple team.

| Setting                                         | GitHub Actions source | Purpose                                             |
| ----------------------------------------------- | --------------------- | --------------------------------------------------- |
| `APPLE_ID`                                      | Organization variable | Apple account used for notarization                 |
| `APPLE_TEAM_ID`                                 | Organization variable | Developer team used for signing                     |
| `APPLE_APP_SPECIFIC_PASSWORD`                   | Organization secret   | App-specific password for notarization              |
| `APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12`      | Organization secret   | Base64-encoded certificate and matching private key |
| `APPLE_DEVELOPER_ID_APPLICATION_CERTS_P12_PASS` | Organization secret   | Password protecting the PKCS#12 identity            |
| `APPLE_DEVELOPER_ID_PROVISIONING_PROFILE`       | Repository secret     | Base64 Developer ID profile for the exact app ID    |

A macOS app that claims a restricted entitlement embeds its matching profile at
`Contents/embedded.provisionprofile` before signing. Validate the profile's team,
App ID, entitlement authorization, expiration, and signing certificate first.
The profile is repository-specific and must not fall back to another member's
organization-level value.

A downloaded `.cer` contains the public certificate; it cannot sign without the matching private key.
Import the signing identity into a temporary CI keychain and remove that keychain during cleanup.
Public release jobs must fail when signing credentials are unavailable; an ad-hoc signature does not satisfy the release gate.
Notarization uses the approved Apple account credentials and the exact signed artifact.

Audit each member through `repos/{owner}/{repo}/actions/organization-secrets` and `actions/organization-variables`.
Check repository-local secrets and variables for overrides too.
List repository environments and inspect each environment's secret and variable metadata for additional access or overrides.
These endpoints expose secret metadata, not secret values.
An HTTP 403 means access is unknown; it does not prove the secret is absent.
Secret visibility does not prove a password is valid, a certificate is current, or a signing job will succeed.

## Artifact validation

Verify packed payloads before staging, and verify selected staged bytes before
approval. Keep the GitHub App's content-write token separate from npm OIDC.
Create immutable GitHub releases as draft, upload the prepared assets, then
publish the draft. Do not overwrite or move an existing release marker.

`.vowen/scripts/check/publish-entrypoints-are-vowen-composed.mts` enforces the
shared publishing entrypoints. `.claude/hooks/vowen/verify-before-publish-guard/`
requires registry-state verification before publication.

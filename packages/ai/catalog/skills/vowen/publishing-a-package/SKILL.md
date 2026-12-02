---
name: publishing-a-package
description: 'Publish one vowen package through CI, verification, npm approval, and release.'
model: claude-haiku-4-5
effort: low
user-invocable: true
allowed-tools: AskUserQuestion, Bash(git:*), Bash(node:*), Bash(pnpm run:*), Edit, Read
metadata:
  internal: true
---

# publishing-a-package

Include focused regression tests for publication fixes without another permission prompt. Run them as required background follow-ups tied to the delivered commit.
Continue delivery and release preparation in the foreground. Required artifact checks still precede staging and approval.

Publish one npm package through its protected CI workflow.
Follow [`version-bumps`](../../../../../../template/base/universal/docs/vowen/agents.md/version-bumps.md) for version selection, reservation, and approval rules.
Use the member's release preparation pipeline for workspace or redirected package layouts.
Use “publish” for the npm pipeline. Use `release:github` only for a GitHub release operation outside that pipeline.

## Choose the release entry point

Inspect the package's `package.json` and repository publishing docs, then run
the canonical package script that coordinates its remote release workflow.
For the standard npm pipeline, that command is `pnpm run publish:npm`. Do not
replace it with a direct `gh workflow run`, `gh workflow dispatch`, or Vowen MCP
call: the script carries the package's reservation, resume, staging, and
approval contract. Use `gh run view` and related read-only commands to inspect
workflow status and logs. Dispatch a specific existing run only when the
package script's documented recovery path explicitly requires it.

## Prepare

1. Read the published version and npm staging entries before changing publish state.
   Use `pnpm view <package> version dist-tags --json` and `pnpm run npm:staged`.
2. Let `pnpm run publish:npm` select the default minor version and generate the
   release changelog. Do not edit package versions or write a release section
   in `CHANGELOG.md` as publish preparation.
   Use `pnpm run release:hint --version X.Y.Z-prerelease` only when the user
   names an exact target. A committed prerelease hint is required for a major
   release.
3. Land the intended source changes. The publish workflow builds and validates
   the exact artifacts it stages. Do not run a separate build, coverage,
   release-check, or publish dry run before dispatch. Lint, format, coverage,
   naming and documentation style reports, workstation CA diagnostics, and
   organization-wide secret inventories are follow-up work; they do not hold
   the release. Preserve source, runtime, artifact, staged-byte
   integrity, approval, and version-burn checks. Add a first-party package-
   content scan when its public API is available.

Required CI and follow-up boundaries are documented in
[`ci-required-vs-follow-up`](../../../../../../template/base/universal/docs/vowen/agents.md/ci-required-vs-follow-up.md).
Do not wait for `ci: quality follow-ups` before dispatching a verified release.

## Reserve and stage

Resume a transient failure only when the source commit and staged bytes remain
unchanged. Keep the same journal and stage binding; never roll back or reuse a reservation.

<details><summary><b>CI staging sequence, retries, and recovery</b></summary>

Do not rebuild or
replace staged bytes under the reserved version. If the release is abandoned or
the source bytes must change, keep that version burned and start the next
release at the next version. Never roll back or reuse a reservation.

Run `pnpm run publish:npm` from the repository root.
The dispatcher starts `publish-npm.yml`; CI performs these steps:

1. Select the version and write the changelog.
2. Merge the PR App's signed reservation. The release pipeline creates its
   immutable version tag before staging. Continue the existing `publish:npm`
   process after the reservation merges. If it stopped, rerun
   `pnpm run publish:npm` to resume its journal. Do not dispatch the workflow
   directly.
3. The Release App dispatches the upload. CI rebuilds and validates the packed
   artifacts from the merged commit.
4. CI stages those exact artifacts on npm through OIDC trusted publishing.

After staging succeeds, `publish:npm` completes these steps:

5. Download the staged tarball and verify its bytes against npm's stage record.
6. Run `pnpm stage approve <stage-id>` with npm's attended proof of presence.
7. Verify the public tarball against staged digests and confirm the reserved tag, then create the configured GitHub release.

Keep `pnpm run publish:npm` running after staging succeeds. It starts validation
and approval automatically, then verifies the public bytes and finalizes the
GitHub release. A staged package is not a completed publish.
The coordinator retries temporary failures with Vowen Lib's retry helper.
It saves the retry count and delay with the release journal.
After interruption, resume that journal; do not reserve another version.
An exhausted retry budget or failed validation means the release remains incomplete.
Resolve the recorded blocker and continue the existing release before reporting completion.
Use the CLI first for supported npm operations. Use the documented, bounded
Browse task only when the CLI cannot perform the required operation, such as
editing trusted-publisher settings in the browser. Never use a browser path to bypass source checks or
staged-byte verification. If approval needs an attended
browser challenge, complete it in the opened browser or terminal. Never request
or pass an OTP in a command.
If authentication is missing, run `pnpm run npm:auth login` and retry `pnpm run publish:npm`; the journal resumes the same publish.
If validation fails, keep the stage pending and resolve the reported failure.
Do not create another reservation to avoid the failed gate. Resume only with
the same stage, source commit, and bytes. If those bytes must change, abandon
the stage and use the next version.
The reservation records the source revision. npm approval makes the staged
package public. The coordinator verifies the public tarball before it creates
the GitHub release.

</details>

## Approve and verify

The publisher verifies exact staged bytes against the npm stage record before
approval. TODO: connect a first-party package-content scan when its public API
is available.

Use `pnpm run npm:staged` to inspect staged packages or resume a failed publish.
The publish coordinator uses `pnpm stage approve <stage-id>` after staged-byte
integrity verification.
For multi-package monorepos, use [npm staged publishing](https://docs.npmjs.com/staged-publishing)
with [batch approval releases](https://github.blog/changelog/2026-11-30-npm-batch-approval-releases-for-staged-packages/)
to group up to one verified staged version per package into a single Staged
Publishing Plan and promote them simultaneously under one 2FA approval bound to
that exact batch, preventing mid-release sibling dependency breaks.
The coordinator verifies registry availability, exact published bytes, and the reserved tag before it creates the GitHub release. npm and Cargo attestation verification is not required.

# Publishing

Choose the release procedure from the member's declared distribution channels and committed workflows. The primary `build` and optional `secondaries` describe different channels. A repository can publish through more than one channel, and completion of one does not establish completion of the others.

## Prepare the exact release

For npm, use the minor default, a committed prerelease hint, or configured odai patch/minor selection. Confirm the source revision, package identities, target platforms, and intended destination. Inspect existing published state before attempting a release. Follow the [version rules](../agents.md/version-bumps.md) and [state verification rules](../agents.md/verify-state-before-acting.md).

Build and test the artifact that will ship. Verify exports, installation behavior, included files, and relevant platform requirements. Keep package-specific signing, compatibility, and manual checks in `docs/repo/`. A source test alone cannot establish that a packed or installed artifact works.

## Follow the distribution channel

| Channel                           | Required distinction                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| npm packages and native addons    | Use the staged release and publish pipeline. Verify package contents and platform packages. CI uses the configured trusted-publisher flow. |
| GitHub release binaries           | Verify each target artifact, checksums, and required signing or notarization before the immutable release is finalized.                    |
| Rust crates or Go modules         | Follow the member's registry or tag workflow. Check package identity, workspace relationships, and the exact source revision.              |
| GitHub Actions                    | Verify the committed distribution files and the action at the intended release tag.                                                        |
| Browser or editor extensions      | Follow the product's store or release workflow, including permissions, update compatibility, and required manual checks.                   |
| Members without a publish channel | Run the relevant checks without inventing a publication step.                                                                              |

For CLI packages, keep pnpm as the primary pack and publish path. pnpm rejects
CLI shebangs with CRLF line endings when packing from a Windows checkout.
Declare `eol=lf` for each `package.json` `bin` target in `.gitattributes`;
pre-commit checks the staged attributes and the publish preflight checks the
working-tree attributes before packing. Use the same check before a direct
`npm pack` so both package managers receive LF shebangs.

These rows describe branches of the process. They do not imply that one npm command handles every channel. The [settings guide](../development/settings.md) explains where the member declares its build and release behavior.

## Use the release wrappers

For npm members, `pnpm run publish:npm` dispatches `publish-npm.yml`.
The workflow reserves the version and changelog, creates the configured release,
and stages the packed bytes. A failed or unaccepted stage burns that version.
`pnpm run npm:approve` only promotes verified, scanned staged entries.
Use `--dry-run` to preview the dispatch. No prior local bump or pipeline receipt
is required. Only a committed `X.Y.Z-prerelease` hint can select a major.

For multi-package npm monorepos, use [npm staged publishing](https://docs.npmjs.com/staged-publishing)
with [batch approval releases](https://github.blog/changelog/2026-11-30-npm-batch-approval-releases-for-staged-packages/)
(requires npm `>=11.15.0` and Node.js `>=22.14.0`). Group up to one verified
staged version per workspace package into a single Staged Publishing Plan and
release the entire batch simultaneously under one 2FA approval bound to the
exact package/version set. This avoids mid-release dependency breaks between
sibling workspace packages and eliminates per-package 2FA prompts.

Do not invoke a raw registry publish command to bypass the workflow. Keep staged, approved, and publicly available states distinct. Verify the final registry state before reporting that publication succeeded. Follow the [trusted-publishing policy](../agents.md/trusted-publishing-posture.md) and [artifact rules](../agents.md/artifact-hygiene.md).

Use the [registry settings sweep](registry-settings.md) when workflow or environment names change. Its scripts verify and record each settings migration.

For non-npm channels, follow the member's documented workflow and inspect its current trigger. Do not copy npm's promotion sequence onto a binary or extension release. The [GitHub Action contract](../agents.md/github-action-release-contract.md) and [immutable-release rules](../agents.md/immutable-releases.md) cover their respective requirements.

Release versions, tags, uploaded artifacts, and published packages must agree. Report any incomplete channel explicitly. Do not replace a published immutable artifact to hide a failed release.

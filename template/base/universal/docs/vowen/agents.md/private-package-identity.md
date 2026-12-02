# Private package identity

Private workspace packages use their directory names.

- Set `name` to the exact directory basename. Do not add a prefix or scope.
- Keep `private: true` and version `0.0.0`.
- Update imports, workspace dependencies, filters, and the lockfile after a rename.
- Keep names unique. Rename one directory if two packages have the same basename.
- Rename a directory if its basename is invalid for npm. The fixer does not sanitize names.
- Packages listed in `release.publishedPackages` belong to the published-package check and retain their public identities.

For example, `packages/build-infra/package.json` uses `"name": "build-infra"`.

## Release version sources

A private root can still supply the version for a GitHub, marketplace, or other non-npm release. The declared `versionSource` keeps that release version instead of `0.0.0`. Its name remains the repository name.

## Enforcement

`.vowen/scripts/check/private-packages-are-unpublishable.mts` checks tracked manifests. Its fixer updates names, versions, and dependent manifests. Run `pnpm install` afterward to update the lockfile and workspace links.

`private-package-name-guard` enforces the same naming rule during edits. Generated build manifests are outside the tracked-manifest check.

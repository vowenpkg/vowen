# GitHub Container Registry (GHCR)

- Build organization container package pages as `https://github.com/orgs/{owner}/packages/container/package/{encoded-name}` and personal account package pages as `https://github.com/users/{owner}/packages/container/package/{encoded-name}`. Never append `/settings` to `/package/{encoded-name}`.
- Build container package settings URLs without `/package/`: `https://github.com/orgs/{owner}/packages/container/{encoded-name}/settings` or `https://github.com/users/{owner}/packages/container/{encoded-name}/settings`.
- Build organization packages policy URLs as `https://github.com/organizations/{owner}/settings/packages` with `ghcrOrgPackagesSettingsUrl(owner)`.
- GitHub disables `Public` container packages at the organization level by default, including for organization owners, on both Free and paid plans.
- Neither organization `Package creation -> Public` nor per-package `Change visibility -> Public` or repository README detach has a GitHub REST API toggle.
- Run those UI changes in a guided attended Browse extension session using `withBrowseTask`, with one explicit prompt for any sudo or 2FA step:
  1. Open `https://github.com/organizations/{owner}/settings/packages`, enable **Package creation -> Public**, and click **Save**.
  2. Open `https://github.com/orgs/{owner}/packages/container/{encoded-name}/settings`, switch **Change visibility -> Public**, and detach the repository README when using OCI `org.opencontainers.image.description` headers.
  3. Verify via `gh api orgs/{owner}/packages?package_type=container --jq '.[] | {name, visibility, html_url}'` and an anonymous GHCR pull.
- Repo-linked package pages use `https://github.com/{owner}/{repo}/pkgs/container/{encoded-name}` (do not append `/settings` there).
- Percent-encode every slash in nested package names with `encodeURIComponent`: `vowen/security-tools` becomes `vowen%2Fsecurity-tools`.
- Resolve live URLs from GitHub with `gh api orgs/{owner}/packages?package_type=container --jq '.[] | {name, html_url, visibility}'` (or `users/{owner}/...` for personal accounts).
- Build URLs in code with `containerPackageUrl(owner, name, ownerType)` from `packages/pasta/src/github/packages.mts` or `ghcrContainerPackageUrl(owner, name, ownerType)` / `ghcrContainerSettingsUrl(owner, name, ownerType)` from `.vowen/scripts/github/ghcr-package.mts`.
- Always pass `org.opencontainers.image.title` and `org.opencontainers.image.description` OCI annotations on `oras push` so detached GHCR packages show a package-specific header description.
- Omit `org.opencontainers.image.source` on monorepo multi-package artifacts when the repo README is detached so pushes do not re-attach the monorepo root README.
- Keep the three GHCR address shapes separate: browser page (`/orgs/{owner}/packages/container/package/{encoded}`), Packages REST API (`/orgs/{owner}/packages/container/{encoded}/versions`), and OCI registry (`ghcr.io/v2/{owner}/{name}/...`).
- Enforced by `packages/check/codify/check-ghcr.mts`.

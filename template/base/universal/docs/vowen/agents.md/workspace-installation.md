# Workspace installation

Test and coverage commands require a complete installation in their checkout.
Each workspace must have its declared dependencies installed. A root dependency
cannot substitute for a missing package-local link in pnpm's isolated layout.

`pnpm run check:workspace-installation` reads workspace manifests and installed package
metadata. It does not import packages, install dependencies, or use the network.
The same check runs before test workers and coverage builds. Preflight and the
shared check runner include it.

Hydrate the vowen payload before installing a fresh checkout. Run
`pnpm install --frozen-lockfile` in that checkout. For a populated local store,
`pnpm install --offline --frozen-lockfile` avoids downloads.

Never install through a `node_modules` symlink into another checkout. Remove
only that symlink, preserve its target, then install locally. The existing
doctor reports this condition and provides the repair command.

Optional dependencies and platform-specific packages follow the manifest's
installation rules. Tests still mock external services after installation.

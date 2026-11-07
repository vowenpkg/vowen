### 2. keel-packageurl-js - `@fleet-registry/packageurl-js`

1. `pnpm run update` so its catalog picks up keel-lib `X.Y.Z`.
2. Release: `pnpm run release:github` runs the readiness chain and
   HARD-STOPS at `bump-stop`, where the **USER names the version**; then
   `pnpm run publish:npm` stages the package under OIDC. The
   **USER approves the staged package in the npm web UI**. The pipeline then
   tags, cuts the immutable GitHub release, and reconciles.

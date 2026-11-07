# Install path enforcement

1. Hydrate the keel payload with `pnpm run keel:update`.
2. Apply the Keel package-script cascade for the member. The canonical `check:paths` script runs `scripts/vowen/check/paths-are-valid.mts`.
3. Verify that `pnpm check` and preflight use that aggregate entry. Hydrate the registered path hooks through the keel payload.
4. Run `pnpm run check:paths --json`. Inspect each entry in `data.checks` and fix failed checks.

Path exemptions live in `pathsAllowlist` within `.config/repo/keel.json`.
An absent key means no exemptions. Each exemption requires a reason.
Use the keel payload for the runner, checks, shared helpers, hooks, and doctrine.

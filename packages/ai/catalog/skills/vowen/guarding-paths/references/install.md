# Install path enforcement

1. Hydrate the vowen payload with `pnpm run vowen:update`.
2. Apply the Vowen package-script sync for the member. The canonical `check:paths` script runs `.vowen/scripts/check/paths-are-valid.mts`.
3. Verify that `pnpm check` and preflight use that aggregate entry. Hydrate the registered path hooks through the vowen payload.
4. Run `pnpm run check:paths --json`. Inspect each entry in `data.checks` and fix failed checks.

Path exemptions live in `pathsAllowlist` within `.config/repo/vowen.json`.
An absent key means no exemptions. Each exemption requires a reason.
Use the vowen payload for the runner, checks, shared helpers, hooks, and doctrine.

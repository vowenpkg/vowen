# Odai cache diagnostics

Odai owns model provisioning, Chrome compatibility checks, and retained diagnostics.
See [odai’s cache commands](https://github.com/example-org/odai/blob/main/docs/cache-diagnostics.md) for setup and usage.

Vowen commands invoke the installed odai CLI:

- `pnpm run ai:odai:cache` provisions and verifies model caches.
- `pnpm run ai:odai:diagnose` inspects retained evidence.
- `pnpm run update:chrome` verifies a candidate before its pin changes.

Odai runs these commands from its repository sources during development.
Other members require an odai release that includes the corresponding CLI commands.
The updater requires a successful result for the exact candidate; unavailable tooling fails without replacing the pin.

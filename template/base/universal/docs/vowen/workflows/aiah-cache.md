# Aiah cache diagnostics

Aiah owns model provisioning, Chrome compatibility checks, and retained diagnostics.
See [aiah’s cache commands](https://github.com/aiahpkg/aiah/blob/v0.2.2/docs/cache-diagnostics.md) (release [`v0.2.2`](https://github.com/aiahpkg/aiah/releases/tag/v0.2.2)) for setup and usage.

Vowen commands invoke the installed aiah CLI:

- `pnpm run ai:aiah:cache` provisions and verifies model caches.
- `pnpm run ai:aiah:diagnose` inspects retained evidence.
- `pnpm run update:chrome` verifies a candidate before its pin changes.

Aiah runs these commands from its repository sources during development.
Other members require an aiah release that includes the corresponding CLI commands.
The updater requires a successful result for the exact candidate; unavailable tooling fails without replacing the pin.

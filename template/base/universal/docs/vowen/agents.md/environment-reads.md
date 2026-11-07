# Environment reads

- Scripts read environment values through `@fleet/lib-stable` helpers.
- Use `getGhToken()` and `getGithubToken()` from `env/github` for their named variables.
- Use `getEnvValue(name)` from `env/rewire` for other string values. Keep existing comparisons and defaults.
- Read Keel API credentials through `readKeelApiToken()` or `readKeelApiTokenSync()` from `secrets/keel-api-token` to retain keychain fallback.
- CommonJS scripts require a manual helper import. The rule does not inject ESM imports into CommonJS files.
- Dynamic keys require a manual conversion after confirming their string type. The rule reports them without an automatic fix.
- Use `safeProcessEnv()` for physical environment snapshots that you restore after temporary writes. Logical overrides must not become physical values.
- The rule reports reads of keys written in the same file without an automatic fix. Choose the appropriate helper for those reads.
- Environment writes, updates, and deletions retain their existing behavior. The read rule does not rewrite assignment targets.
- Generated files and dependency-free bootstrap scripts retain their existing environment access.
- `keel/prefer-vowen-lib-env` enforces reads in authored scripts. `keel/use-vowen-canonical-api-token-getter` enforces Keel credential access.

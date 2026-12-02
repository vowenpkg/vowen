# Jouet bundle split

This directory defines three separately addressable capabilities:

- `runtime/bundle.json` pins Jouet's upstream release artifacts and SHA-256 digests. Bundle publishing must fetch the selected platform archive, verify it against the pinned digest and upstream provenance, and place the verified binary plus Jouet's license notice into the immutable OCI bundle. The source repo stores the descriptor, not duplicate binaries.
- `repo/bundle.json` depends on the runtime and invokes Jouet setup with `--shared`. It accepts only previewed paths in the current checkout. A home-directory hook config or skill path is a hard error. This is the only Jouet capability that a repo install can select.
- `global/bundle.json` depends on the same runtime but invokes setup with `--global`. It is not in the repo bundle's dependency closure and requires an explicitly requested user-level integration plan.

The Vowen package/build layer should deduplicate the runtime bytes by digest when publishing both capabilities. It must not merge the scope manifests or their ownership records. Vowen must not run Jouet's mutating uninstall command: use its dry-run only, then remove Vowen-recorded handlers for the selected agent/scope. Keep shared skill files until their final enabled agent reference is removed. Repo and global updates/removals operate independently.

The repo manifest's allowlist reflects Jouet v0.0.3 `--shared` destinations. Claude Code writes its skills directly under `.claude/skills/`; other harnesses use `.agents/skills/`. v0.0.3 does not create the later Claude skill link/copy behavior. When the session primer is disabled, setup may also propose the optional `jouet` usage skill, so both skill names are allowlisted. Jouet's structured `--dry-run --json` output is only a plan: Vowen must resolve destinations, reject symlinks and out-of-checkout paths, stage changes away from the target, and apply reviewed regular-file deltas with no-follow atomic writes. Treat `keep` and `unchanged` as valid read-only actions. Preserve user-edited skills and shared skills still referenced by another enabled agent.

Upstream version is pinned at 0.0.3. Regenerate this metadata only through a reviewed release-ingestion change; never resolve `latest` during install. The release does not publish an x86_64 macOS binary.

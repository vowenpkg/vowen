# module-noun-name-guard

**Event:** PreToolUse (`Edit`, `Write`, `MultiEdit`) · **Type:** guard (blocks) · **Scope:** vowen repos only

Blocks **creating** a new `src/` module whose filename is a verb-phrase action - `trim-publish-manifest.mts`, `create-release.mts`, `fetch-packument.mts`. Vowen/vowen-lib modules are concise **NOUN** names that group the related functions for a domain (`manifest.mts` holds `trimPublishManifest` + `createPackageJson`, reachable via one `exports` entry); we don't do one-method-per-file.

## Allowed (passes)

- Single-word names - `manifest.mts`, `normalize.mts`: a one-word verb reads as the domain.
- Noun-phrase names - `package-json.mts` (first segment isn't an action verb).
- Predicate prefixes - `is-number.mts`, `has-foo.mts`.
- Exempt stems - `index`, `types`, `constants`, `primordials`; `<module>.test.mts`; `.d.mts`.
- Anything outside a `src/` segment (scripts, config).
- Editing a file that already exists (creation-only; never disturbs prior layout).

## Bypass

Type `Allow module-noun-name bypass` for a deliberate exception.

See [`docs/vowen/agents.md/module-naming.md`](../../../../../template/base/universal/docs/vowen/agents.md/module-naming.md).

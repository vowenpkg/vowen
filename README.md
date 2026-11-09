# Vowen

Vowen is an opinionated development toolkit for carrying agent guidance and repository practices between projects without requiring them to adopt a new layout. Its active catalog provides utilities, hooks, build plugins, actions, and settings; selected files are copied into each project's ownership.

Choose pieces as needed from the [catalog](catalog/manifest.json), reviewing dependencies and readiness before applying them. The compiled CLI and MCP share a local catalog cache through a per-user daemon; generated project files remain independent. Private `~/.vowen/` storage holds local state and caches.

The [compiled distribution](docs/architecture.md) includes the CLI, MCP server, and runtime catalog under `dist/`. Template outputs are delivered only when a reviewed inventory entry maps them to a selected project context; source files without that mapping are not installed.

## Repository toolkit

Build the standalone distribution with Node.js 26+ and pnpm. Runtime commands use
the compiled files in `dist/`; the build bundles development dependencies and
requires no runtime package installation:

```sh
pnpm run build
node dist/bin/vowen.mjs
node dist/bin/vowen.mjs guide --root /path/to/repo
node dist/bin/vowen.mjs setup --root /path/to/repo
node dist/bin/vowen.mjs catalog
node dist/bin/vowen.mjs contexts --root /path/to/repo --json
node dist/bin/vowen.mjs inline utility/arrays/unique action/check --root /path/to/repo --dry-run
node dist/bin/vowen.mjs inline utility/arrays/unique action/check --root /path/to/repo --apply
node dist/bin/vowen.mjs inline action/debug settings/rustfmt settings/clippy settings/clang-format settings/clang-tidy settings/golangci --root /path/to/repo --dry-run
node dist/bin/vowen.mjs agents --root /path/to/repo --apply
node dist/bin/vowen.mjs migrate-settings --root /path/to/repo --source /path/to/settings.json --dry-run --json
node dist/bin/vowen.mjs migrate-settings --root /path/to/repo --source /path/to/settings.json --apply
node dist/bin/vowen.mjs daemon start
node dist/bin/vowen.mjs daemon status
node dist/bin/vowen.mjs daemon stop
```

`vowen agents` explicitly exports generic, agent-neutral Markdown preferences
from `~/.vowen/AGENTS.md` (or `VOWEN_HOME/AGENTS.md`) into the target project's
`.vowen/AGENTS.md`. Optional details in `~/.vowen/docs/agents.md/` are routed to
`.vowen/docs/agents.md/`. If the project already has a root `AGENTS.md`, the
command adds a small optional pointer there. It does not create that file.
Create the personal source yourself, or pass `--source`; Vowen does not
activate preferences automatically or change user-level agent configuration.
Preview first. Hash-checked sections preserve other project guidance and
prevent overwriting locally edited Vowen-owned content.

`vowen migrate-settings --source <file>` imports the validated, consumer-backed
parts of a legacy settings JSON file into `.vowen/config.json`. Preview first;
unsupported fields are listed by path and are not copied. Apply refuses to
overwrite an existing Vowen config, so resolve any existing settings
explicitly rather than relying on compatibility behavior.

With no arguments in a human interactive terminal, Vowen opens a guided task menu. `vowen guide` opens that menu directly; `vowen guide --json` lists its available tasks. `vowen setup` opens the setup wizard, which offers utilities, GitHub Actions (including the debug action), editor and language settings for Rust, C++, and Go, hooks, and optional [Jouet](https://jouet.jdx.dev/) integration. It shows readiness and a file preview before applying. Agent sessions and noninteractive terminals show help instead of opening prompts. For noninteractive setup, pass explicit selections:

```sh
node dist/bin/vowen.mjs setup --root /path/to/repo --snippets utility/run,settings/editorconfig,hook/check --agent codex --snapshot --apply
```

<details>
<summary>Ownership, local storage, and hook builds</summary>

- Generated files belong to the repository. `.vowen/config.json` records selections; `.vowen/snippets.lock.json` records source and output hashes. Reapplying unchanged selections is a no-op. Local edits cause conflicts before writes. There is no force-overwrite switch.
- `vowen inspect` and `vowen plan` are read-only. Ordinary catalog generation is offline. Jouet installation uses the existing pinned, verified downloader.
- `vowen contexts` reports npm, Rust, Go, and C++ markers, declared workspace roots, and nested Git repositories without changing project files. Use `discover_contexts` through MCP for the same read-only report. An unclear repository shape or external multi-repository setup is not guessed.
- `vowen install --apply` creates `~/.vowen/bin/vowen`; add that directory to `PATH`. The wrapper points to this checkout's `dist/`, which must remain available. Use `--home` or `VOWEN_HOME` to relocate machine storage.
- CLI catalog requests and MCP share the lazy per-user daemon and its cached catalog. It stays running until `vowen daemon stop`.
- `vowen snapshot --apply` builds a V8 snapshot and a native launcher under `~/.vowen/snapshots/`, keyed by runtime and source content. It prints the executable path. Invoke it as `<launcher> check scripts/check.mjs`. It executes the frozen generated dispatcher; rebuild after changing hook sources. It does not activate Git or agent hooks automatically.
- Native launcher compilation uses `cc` on macOS/Linux. Snapshot generation smoke-checks the blob before returning a launcher. Without a compiler, or on Windows, a script runs the ordinary dispatcher. The native launcher falls back to source if its recorded Node executable or snapshot blob changes.
- Setup progress lives in `.vowen/setup-progress.json`. A failed optional step records `paused`; rerun the same command to retry. Global agent settings are not changed.

</details>

## Rolldown snippets and catalog audit

The [interactive catalog audit](docs/catalog-audit.html) reviews usefulness, portability, dependencies, individual methods, and test evidence. It distinguishes import/build checks from behavioral coverage and records confirmed defects.

The [Rolldown plugin shelf](catalog/rolldown/README.md) includes exact aliases, unreachable assertions, digest-pinned overrides, output budgets, and build reports. Each promoted plugin copies its tests alongside its implementation:

```sh
node dist/bin/vowen.mjs inline rolldown/unreachable rolldown/build-report --root /path/to/repo --apply
```

<details>
<summary>Audit evidence and reproduction</summary>

Saved evidence is under `docs/audit/`. The audit checked all 381 selectable utility imports under restricted Node permissions and bundled all 131 catalogued replacements. It also ran 997 adapted utility behavior tests and 30 Vowen/plugin checks. This is not behavioral coverage of every archived method; the explorer marks missing evidence and known defects.

Run `pnpm test` for Vowen CLI and generated utility tests. Utility source suites are listed in `test/config/`; package replacement suites and any unavailable cases are recorded in `test/packages/manifest.json`.

</details>

## Module replacements

`catalog/packages/` contains local replacements for 139 dependency packages. Select replacements to inline them into a repository:

```sh
node dist/bin/vowen.mjs inline package/hasown package/array-flatten --root /path/to/repo --apply
```

Use the generated plugin in that repository's Rolldown configuration:

```js
import { vowenReplacements } from './scripts/vowen/build/rolldown.mjs'

export default {
  input: 'src/index.mjs',
  plugins: [vowenReplacements({ packages: ['hasown', 'array-flatten'] })],
}
```

<details>
<summary>Replacement selection, reachability, and stubs</summary>

The plugin resolves selected imports to copied registry files, including supported subpaths and import/require export conditions. Keep selected imports out of Rolldown's `external` list. The catalog exposes registry-manifest entries with source packages present in this copy; the complete copied collection is available for further integration. Some replacements still have external dependencies or runtime requirements: copying the source is not a claim that every package is standalone or API-compatible with every original version.

Rolldown performs reachability analysis and tree shaking. Vowen preserves each replacement's side-effect declaration and emits `vowen-reachability.json` with replacement and rendered-module evidence. It does not globally declare application code side-effect-free.

For a dependency behind a disabled feature, an explicit assertion can provide a temporary stub:

```js
vowenReplacements({
  packages: ['hasown'],
  unreachable: {
    'optional-feature': {
      exports: ['default', 'start'],
      reason: 'Feature disabled by this build configuration',
    },
  },
})
```

The build fails if the stub survives tree shaking. Stubs cannot silently replace reachable behavior. This is a build assertion, not a general proof about dynamic execution. Further compatibility work and per-replacement tests are required before enabling broad automatic replacement.

</details>

## Codemods

`catalog/codemods/source/` contains TypeScript codemod inputs maintained with Vowen's utility catalog. `catalog/codemods/functions/` contains standalone function snippets ready for insertion into existing code.

```sh
node dist/bin/vowen.mjs codemods
# Put this marker in a JavaScript/TypeScript file: // vowen:inline array-unique
node dist/bin/vowen.mjs codemod array-unique --file src/example.mjs --root /path/to/repo --dry-run
node dist/bin/vowen.mjs codemod array-unique --file src/example.mjs --root /path/to/repo --apply
```

These codemods paste functions at an explicit marker. They do not rewrite imports or rename conflicting bindings automatically. For a utility with dependencies, use `vowen inline utility/<path>` to generate its module and required helpers, then import the local file.

<details>
<summary>Catalog maintenance and validation</summary>

Catalog entries declare output files and dependencies in `catalog/manifest.json`. All selected outputs appear in the plan. Add new actions, settings, or hook handlers there; hook handlers are combined into one dispatcher. Utility implementations and package replacements are maintained directly in Vowen's catalog.

Maintainers regenerate standalone utility snippets with `VOWEN_ROLLDOWN_MODULE=/path/to/rolldown/dist/index.mjs node scripts/catalog/index-codemods.mjs` and package selections with `node scripts/catalog/index-replacements.mjs`.

Agent detection incorporates session signals reviewed in [`@vercel/detect-agent` 1.2.7](https://www.npmjs.com/package/@vercel/detect-agent/v/1.2.7). `utility/detect-agent` is available for inlining. Unknown `AI_AGENT` names still count as agent sessions; persistent install paths and credentials do not. `vowen inspect --json` reports the detected family and signal name without exposing session identifiers. Detection controls presentation only, never permissions.

Optique 1.3.6 is a development dependency bundled into `dist/`; the generated runtime has no external package imports.

Run `node --test test/vowen/*.test.mjs`. To include real Rolldown integration tests, set `VOWEN_ROLLDOWN_MODULE` to an installed Rolldown `dist/index.mjs`. The tests cover previews, conflict protection, symlinks, dependency generation, function insertion, hook exit-status parity, replacement resolution, dead-code removal, and reachable-stub rejection. The full copied source corpus has not been individually runtime-tested.

</details>

## What is here

- `catalog/`: Vowen-owned utilities, exact-name package replacements, codemods, readiness, and build metadata.
- `src/vowen/` and `bin/`: CLI and MCP build inputs.
- `dist/`: generated standalone CLI, MCP server, and runtime catalog assets.
- `template/inventory.json`: classification for reviewed template outputs; source directories alone are never install instructions.
- `settings/`: a reference schema and example; no provider reconciler is active.
- `bundles/agent-workflow/jouet/`: pinned upstream Jouet runtime metadata and explicit integration scopes.
- `scripts/setup/jouet.mjs`: verify and install the selected Jouet release into a target repository.
- `scripts/publish/jouet-bundle.mjs`: verify upstream release archives and assemble an OCI artifact for optional publication.

## Install Jouet in a repository

From this checkout, preview or install repo-shared hooks in a target Git repository:

```sh
node scripts/setup/jouet.mjs --agent codex --root /path/to/repo --dry-run
node scripts/setup/jouet.mjs --agent codex --root /path/to/repo
```

The installer downloads the pinned v0.0.3 archive and Packslip bundle, cryptographically verifies the release statement and archive digest, and stages Jouet's hook changes outside the target before applying them. It supports Claude, Codex, Copilot, Cursor, and Gemini. It requires Node.js 26+, Git, and `tar`; global agent settings are never changed. The repo's `.vowen/tools.lock.json` records the release and all platform archive digests. x86_64 macOS is unsupported by Jouet v0.0.3.

## Publish the Jouet bundle

Preview or build the full verified bundle locally:

```sh
node scripts/publish/jouet-bundle.mjs --dry-run --json
node scripts/publish/jouet-bundle.mjs --output /tmp/vowen-jouet-bundle
```

To publish, install ORAS 1.3+ and log in to GHCR with a token that can write packages, then run:

```sh
node scripts/publish/jouet-bundle.mjs --push --json
```

The publisher verifies the signed release statement before reading its artifact metadata, checks every platform archive, and tags the OCI package with a digest of the bundle index. The default target is `ghcr.io/jdalton/vowen`; `--push` is required for any registry write. A new personal GHCR package defaults to private. CLI-published packages may need their repository link and access settings confirmed in GitHub after first publication.

The [Jouet bundle workflow](.github/workflows/jouet-bundle.yml) runs only when a bundle descriptor, publisher, or vendored Packslip verifier/license changes. Pull requests build and attach a review artifact with read-only permissions. Changes merged to `main` verify and build the bundle, then publish it to GHCR using the workflow's short-lived `GITHUB_TOKEN`. The package inherits this private repository's visibility and permissions. No registry write happens from a pull request.

## Distribution and ownership

Catalog generation copies the selected source and its required helpers into the target project. The project owns the result; source changes here do not silently update existing copies. Vowen records selection and output hashes so later explicit generation can detect local edits before writing.

Pinned artifacts can transport optional tools such as Jouet. They do not establish shared file ownership, a central project roster, or a producer-controlled runtime. The archived template tree is not a publishable Vowen capability.

### Local secret review

Run `pnpm security:report` with Gitleaks installed to scan tracked and eligible untracked files and open a self-contained HTML report in your browser. Use `--no-open` to generate it without launching a browser. Reports stay in ignored `.vowen/reports/` and omit credential values. Reviewed nonsecret matches are recorded in `scripts/quality/secret-review.json`, bound to the file, detection rule, and matching line hash. New or changed matches exit with status 1 for review. Ignored files and previous Git history are outside the scan.

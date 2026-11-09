# Repository lifecycle and context plan

## Status

The user confirmed the canonical config path, initial profile families,
visit-first discovery, migration as the preservation path, replacement-style
initialization, and the initial release ecosystems. The user also confirmed
that initialization replaces only selected managed tool configuration, uses
a preview/clean-tree safeguard, package outputs have zero external runtime
package dependencies, Homebrew defaults to a dedicated tap, and executable
targets are selected per profile. The managed-file inventory is an
implementation deliverable. The snippet lock should be committed with shared
generated files; transient setup progress should not be. The user also
confirmed that migration should guide people through a connected stack of
package-manager, external-tool, firewall/wrapper, workspace, dependency-soak,
and build choices rather than offering an unstructured snippet picker.

## Current state

Vowen currently installs explicitly selected catalog snippets into a Git
working tree. It has read-only `inspect` and `plan` commands, conflict-aware
preview/apply, optional Jouet setup, agent-guidance export, and a standalone
Rolldown distribution. It now has a v2 config schema, a standalone ATA
validator, and a deterministic path-context resolver. The planner records
resolved repository contexts and selected layers in generated
`.vowen/context.json`, and emits the universal EditorConfig plus Rust, C++, and
Go profile settings from canonical catalog sources. Other universal bundles
are not yet emitted. Repository `init`, `migrate`, and `visit` commands are
not implemented.

The existing planner reads `.vowen/config.json` and
`.vowen/snippets.lock.json` (`src/vowen/plan.mjs`). Config v2 records snippet
IDs and path-scoped contexts; profile resolution is connected to rendering for
the current canonical settings inventory. `src/vowen/catalog.mjs` writes
`.vowen/context.json` as derived repository and snippet metadata; it is not the
versioned repository profile. Root and template ignore rules now allow only
the canonical config and ownership lock while keeping other `.vowen` state
ignored. Some Rolldown catalog outputs still target `.config/vowen/rolldown/`.

`template/base/universal` is intended as the default layer every configured
repository receives, but its current tree is not yet a safe delivery inventory:
5,032 files (about 28.8 MB) span agent resources (1,981), repository automation
(2,284), tool configuration (350), docs (221), GitHub integration (89), Git
hooks (64), tests/patches/assets (38), and root guidance/settings (5). The tree
also contains source-repository and organization-specific assumptions. Keep the
universal intent; classify every deliverable into universal, conditional,
Vowen-development-only, or receiving-repository-owned material before
rendering. Do not recursively copy the directories.

The conditional source tree currently has 38 files across 13 capability
directories. Seven catalog destinations overlap template outputs and all seven
contents differed. The seven duplicate template copies are now removed; the
catalog settings/action sources are canonical. The explicit `template/inventory.json`
selects the universal EditorConfig and Rust/C++/Go profile settings from those
canonical catalog sources. All 38 remaining conditional source files are
explicitly excluded because their workflows, scripts, docs, and build
configuration depend on Vowen's own layout or services. Context rendering
tests verify none are copied.

The universal tree's 1,981 `.claude` files include 367 hook packages, 268
skills, 14 commands, 13 rules, and 8 agents. The current dispatcher recognizes
362 hooks: 143 general guards, 74 general nudges, 63 convention guards, 32
convention nudges, 10 governance hooks, and 40 other hooks. The user chose
core safety hooks as universal, convention/capability hooks as opt-in, and
Vowen governance as development-only. Do not copy the full Claude settings
file: it activates the full dispatcher and embeds Vowen-specific environment,
permission, and startup behavior. Core-hook shipping still needs a reviewed
allowlist, dependency closure, and a standalone runtime artifact.
The current candidate closure reaches Vowen scripts, Git-hook helpers, and
additional Vowen-owned modules; the inventory explicitly withholds these hooks
until those local dependencies are independently bundled and validated.

Treat the 2,284 `scripts/vowen` files and the 350 `.config/vowen` files
(including a 309-file Oxlint plugin) as Vowen-development-only by default.
Promote a subset only when it has an explicit consumer-facing capability,
dependency closure, and tests. Keep MCP endpoints, credentials, organization
integrations, and repository-specific policy receiving-repository-owned.

The generated Prim files are now included in the standalone distribution, and
`test/vowen/distribution-manifest.test.mts` checks every packaged catalog
source against its manifest. This prerequisite is complete.

The eight executable target triplets and artifact naming rules already exist
in retained template source. So do npm/Cargo identity validation, GitHub
release asset manifests, and a Homebrew formula/tap publisher. These are
reusable design and implementation sources, but the root README describes
`template/` as not selectable; they are not yet integrated into Vowen's active
repository lifecycle.

## Legacy settings mapping

The supplied archive example is at `.config/repo/socket-wheelhouse.json`; its
declared schema is `.config/repo/socket-wheelhouse-schema.json`. The archive
example has three example-only fields with verified consumers (`bornTested`,
`typedVerdicts`, and `gitAuthors`) and one without a consumer (`codexSkills`).
Do not carry the last field into Vowen config. The old schema leaves root
additional properties open, so example-only fields were not schema-validated
there.

Map verified example settings into structured sections of the canonical
`.vowen/config.json`: `repoName` and `repo.type` to `project.repository`;
`build` and `secondaries` to `project.build`/`project.release.targets`;
`capabilities` to `project.capabilities`; `ai` to `project.assistance`;
`docs.surfaces` to `project.documentation`; `workspace` to
`project.workspace`; release policy to `project.release`; and `vitest.lanes`
to `project.quality.testLanes`. The validated ratchets map to
`project.quality.untestedEntryScripts` and
`project.quality.untypedHookVerdicts`; the validated `gitAuthors` policy maps
to `project.git.identity`. Preserve no raw unknown values: report unresolved
field paths without copying them. A capability with no repository-relative
path does not create a context; ask for that path rather than guessing.

`vowen migrate-settings --source <file>` previews the mapping and writes only
with `--apply`; it refuses to overwrite an existing Vowen config. The mapper
validates its result against the v2 schema, creates Rust/C++/Go contexts only
from explicit package-root paths, omits unsupported fields, and reports their
paths as unresolved. `codexSkills`, unreviewed coverage/CI policy, and
unsupported Vitest settings remain unresolved rather than copied.

## Confirmed configuration choice

Use **`.vowen/config.json` as the one canonical, version-controlled Vowen
project configuration**. The user selected this existing path rather than
introducing `vowen.json`, `.vowen.json`, or a second `.config/*` source. The
path is namespaced, already has an implementation and tests, and aligns with
the decision to keep Vowen-owned project material under `.vowen/`.

Give the config a `$schema` and explicit `schemaVersion`. Version 2 records
snippet selections and path-scoped contexts, with exactly one profile per
context path and optional conditions. A profile selects its required baseline
layers; explicit conditions add optional layers. Mixed-language repositories
compose multiple contexts rather than choosing a single repository-wide
profile. Detection may suggest values, but the committed config should record
the resolved choices; do not make filesystem heuristics the sole source of
truth. Accept one canonical path rather than silently resolving several
competing config files.

Use **ATA alone** for config schemas, type inference, validation, and
ahead-of-time compilation. Its schema-first API (`defineSchema`/`Infer`) keeps
the schema as standard JSON Schema while deriving TypeScript types; its
type-first `schemaOf` path is another option, but prefer schema-first for the
versioned repository config and editor `$schema` support.

Prefer ATA's ahead-of-time path for Vowen's fixed config schemas: generate a
standalone validator module during the package build, with no ATA runtime
dependency, and ship that module in the CLI distribution. The config values
remain user-editable at runtime; it is the schema, not the config data, that
is precompiled. The package build runs `ata compile` to emit a standalone
module before assembling the distribution; `verify:config-schema` compares
the compiled module against ATA runtime behavior. Keep ordinary runtime
validation only for schemas that are genuinely supplied dynamically. The
legacy archive used both TypeBox and ATA; Vowen
does not need to carry TypeBox forward. Its small dependency-free
commit-cascade reader separately hand-validates only the fields that runner
consumes. Preserve Vowen's zero-external-runtime-dependency goal.

References: [ATA API: standalone
pre-compilation](https://github.com/ata-core/ata-validator/blob/master/docs/API.md#standalone-pre-compilation),
[TypeScript generation](https://github.com/ata-core/ata-validator/blob/master/docs/typescript-gen.md),
and [proof of no runtime code generation](https://github.com/ata-core/ata-validator/blob/master/docs/proof-no-code-generation.md).

Make the version-control boundary explicit:

- Track `.vowen/config.json` and project-owned Vowen guidance.
- Track `.vowen/snippets.lock.json` with generated files so ownership hashes
  and conflict detection survive a fresh clone.
- Move retry/progress records to machine state or ignore them; do not commit
  `.vowen/setup-progress.json`.
- Keep daemon caches and credentials outside the repository.
- Move Vowen-owned generated tooling from `.config/vowen/` to `.vowen/` as
  those catalog entries are migrated.

Add narrowly scoped ignore exceptions for the files meant to be tracked;
do not unignore all hidden or runtime state. A one-time migration can read the
legacy `socket-wheelhouse.json`, preview the mapped `.vowen/config.json`, and
write only after explicit approval.

## Existing planner integration

The config is schema version 2 with `snippets` and path-scoped `contexts`.
Reject the superseded snippet-only schema rather than maintaining runtime
backward compatibility. Any future migration from external settings remains
an explicit one-way import adapter, not support for old Vowen config files.

Extend rather than duplicate the existing planning machinery:

- `catalog.select()` resolves snippet dependencies; the context resolver
  should map selected repository profiles to catalog IDs and pass them through
  that dependency resolver.
-   `catalog.render()` returns generated files, source hashes, and the derived
  `.vowen/context.json`. It records the resolved repository profile/condition
  selections as well as snippet metadata. Keep that file generated;
  `.vowen/config.json` remains the authoritative user-edited selection. The
  context resolver maps required profile layers and optional conditions
  deterministically.
- `plan()` already calculates create/update/conflict states against
  `.vowen/snippets.lock.json`, and `apply()` preflights the full write set and
  atomically writes changes. Lifecycle preview/apply should share these
  ownership and conflict safeguards while adding explicit lifecycle-specific
  delete/replace actions.
- Update `.gitignore` narrowly so the selected config and generated ownership
  lock can be committed without exposing transient state, caches, or secrets.

## Lifecycle contract to implement

1. **Visit** discovers the repository and identifies whether the relevant
   conventions are absent or already configured. It recommends initialization
   for a new/unconfigured target and migration where Vowen-managed concerns
   already have configuration. Visiting does not install Vowen files, alter
   lint/format rules, or run project commands. It may still support the user's
   repository work, including branch/PR work: that work is not Vowen
   initialization. Use the project's own lint/format/build commands. Keep
   Vowen's agent guidance available as secondary guidance; on conflict, the
   repository's agent instructions take precedence.
2. **Initialize** is the clean replacement path: remove the old configuration
   for selected Vowen-managed concerns and apply the chosen universal and
   conditional profile. It is not a migration and does not ask how to preserve
   old values. The user selected a path-by-path preview, explicit `--apply`,
   and a clean working tree for affected files. Build an explicit managed-file
   inventory; never delete source, manifests, unrelated configuration, or user
   data outside that inventory.
3. **Migrate** carries forward the existing configuration while shifting it
   into the selected Vowen context. It asks questions where repository
   settings, binary format, targets, or release choices do not map
   unambiguously. Each adapter describes transformations, preserves
   unrelated/unknown config, and blocks on unresolved conflicts. It must
   support preview, apply, rerun/idempotency, and recovery.

Treat universal material as unconditional. Add conditional material only
when the repository config declares the matching language, toolchain,
repository shape, or capability. Multiple conditions may compose; their
ordering, conflicts, and inheritance must be deterministic and tested.

The user confirmed these initial profile families: JavaScript/TypeScript,
Rust, C/C++, Go, production WASM, and mixed-language/monorepo composition.
Release support must include GHCR/OCI, GitHub Releases, npm, crates.io, and
Homebrew.

## Guided migration composition

The migration wizard must model prerequisites and follow-on choices as a
connected plan. Do not present related pieces as unrelated snippets or install
one layer while leaving its required companion configuration absent.

The starting package/tooling chain to model is:

1. **Package manager and workspace:** use pnpm broadly as the preferred
   workspace/task-control manager and keep its version pinned. Use mise to
   install and pin language runtimes and CLI tools, including Node. Nub may be
   used as a compatibility launcher where it adds value, but should not
   duplicate mise's Node version ownership.
   Leverage pnpm's
   workspace/configuration support for Python and Rust projects where
   applicable. Preserve uv, Cargo, and Go modules as the canonical dependency
   managers and lockfiles for those ecosystems.
2. **External tools:** populate a versioned `external-tools.json` inventory
   with the required source, target/platform mapping, and integrity data.
3. **Secure tool execution:** configure Socket Security Firewall (SFW) for
   supported package/tool downloads and install the wrappers that route
   commands through it. Keep machine certificates, tokens, and wrapper state
   out of committed repository policy.
4. **Dependency updates and soak:** define category-specific windows (including
   the existing one-day and seven-day categories), then map each category to
   the native enforcement available in its ecosystem. Taze is one adapter in
   the update workflow, not the overall soak system.
5. **Build/release:** select the JavaScript Rolldown or language-native build
   profile, its artifact subset, Packslip binary-release metadata where
   applicable, and only then the relevant registry adapters.

The migration wizard should detect existing package managers/workspaces,
show which links in this chain are already satisfied, and ask only questions
needed to translate existing choices. It must not silently rewrite project
lint/format rules during a visit. pnpm is the broad workspace/task-control
layer, including for mixed Python/Rust repositories where its configuration
supports the needed workspace behavior; mise pins and installs runtimes and
CLI tools. `pnpm run update` is the preferred entrypoint for the repository's
update orchestrator; that script can invoke Taze, uv, Cargo, or other
ecosystem tools as appropriate. Nub offers overlapping capabilities:
`nub run` and `nub <file>` provide script/file execution and Node-version
compatibility, while `nub install`/`nub update` are an alternate
package-manager path. Keep pnpm as the package/lockfile authority; do not let
pnpm and Nub mutate the same lockfiles. Configure mise as the Node version
owner; Nub is optional if it consumes mise's selected Node and adds
interoperability value.
Do not enable Nub's package-install or remote package-run paths until tests
prove they preserve the selected package manager's lockfile,
category-specific soak rules, and SFW network controls. Native package
managers remain authoritative for their own dependencies and lockfiles.

Soak policy is category-driven, not a single hard-coded duration: for example,
a one-day tooling category and a seven-day general dependency category must
retain their distinct windows across update selection and installation
enforcement. Use each ecosystem's native age gate where available: pnpm for
JavaScript installs, uv's `exclude-newer` for Python, and Cargo's native
minimum-publish-age resolver gate for Rust. Cargo soak requires a toolchain
that supports the feature: use a supported stable release when available,
otherwise pin the required nightly. Taze is only one possible JavaScript
updater; the update orchestrator must work with whatever ecosystem tools the
repository has selected. Keep category-to-window policy as the source of
truth and test that adapters, generated config, update scripts, and lock
validation agree. Ecosystems without native gates need an explicit fail-closed
validation path rather than silently dropping the policy.

### Retained tooling inventory and adaptation boundaries

- **External tools:** `template/base/universal/scripts/vowen/setup/external-tools.json`
  is the bootstrap inventory with pinned versions, release sources, platform
  assets, and integrity values. The adjacent install helpers verify and rack
  those binaries. `template/base/universal/.config/vowen/external-tools.json`
  is a narrower C/C++ tool set (including CMake and LLVM), not a second
  universal inventory. Reuse the schema and integrity-checked installer
  patterns, but define one project-facing `.vowen/external-tools.json` contract
  and coordinate it with mise so a tool has one authoritative version pin.
- **SFW:** `scripts/vowen/setup/tools.mjs` bootstraps the firewall and writes
  package-manager shims; `tools-sfw.mjs` generates the per-manager wrappers.
  The current manager set covers npm/yarn/pnpm/pip/uv/Cargo, with optional
  enterprise-only managers. Shims and persistent CA material are user-local,
  not repository config. Split reusable firewall routing and trust setup from
  source-repository-specific credential bridges, TLS snapshots, token names,
  and `~/.vowen/` paths. Enable wrappers only for selected managers and
  supported SFW editions.
- **Update orchestration and Taze:** `scripts/vowen/update.mts` drives the
  four Taze passes whose arguments are centralized in
  `scripts/vowen/constants/taze-passes.mts`; `UPDATE_CATEGORIES` supplies
  category windows, including one-day and seven-day categories. Taze is one
  JavaScript adapter in the repository's `pnpm run update` workflow, alongside
  uv/Cargo and other selected ecosystem lanes. Source-repository scopes,
  first-party
  zero-day exceptions, package lists, patch reconciliation, and catalog
  policies are not universal defaults.
- **pnpm overrides:** use [Pastoralist](https://github.com/yowainwright/pastoralist)
  as the npm-ecosystem helper for maintaining and reviewing pnpm override
  records. It tracks override dependents and lifecycle metadata; keep override
  policy reviewable, preview changes first, and do not enable its security
  providers or postinstall hook implicitly.
- **Soak enforcement:** retain uv's native `exclude-newer` plus lock checks,
  Cargo's native minimum-publish-age resolver gate (nightly until a suitable
  stable Cargo is available), and fail-closed validation for ecosystems
  without a native gate. The category-to-window policy is shared; native
  config, updater selection, and lock validation must agree.
- **Config discovery:** Taze's current CLI policy is passed explicitly by the
  update wrapper because its config discovery does not find the retained
  `.config/vowen/taze.config.mts` file. Keep `.vowen/` as the repo-owned
  configuration boundary and have the wrapper provide the selected policy,
  rather than copying this source repository's config into a root-level Taze
  file.

These are implementation sources, not drop-in Vowen profiles. Adapt them into
the active catalog/context architecture; do not carry source-repository-only
credentials, package scopes, filesystems, or policy defaults into unrelated
repositories.

### Shared settings and managed blocks

The user wants one canonical source behind settings that overlap between
catalog snippets and broader template layers. Keep intentionally distinct
project-specific material where outputs differ, but derive overlapping
configuration from shared managed fragments. For formats that support
comments, use `<vowen>...</vowen>` markers; update the managed portion while
preserving user content outside it. The marked region is Vowen-owned and
read-only for repository authors; Vowen alone writes its generated content.
An edit inside the block violates the supported contract: compare it with the
recorded generated content and report a conflict rather than silently
preserving or overwriting the edit. Strict JSON needs an AST-aware merge
instead of comment markers. Mark committed generated files opaque in
`.gitattributes` (`linguist-generated=true -diff`) and ignore Vowen-owned
files that are not meant to be committed. Files wholly generated and owned by
Vowen are filesystem-read-only after apply; Vowen temporarily restores write
permission while replacing them, then clears the write bits again. Hybrid
files containing user content and `<vowen>` regions remain writable as files;
only their managed regions are Vowen-owned. User-selected config such as
`.vowen/config.json` remains writable.

### Wizard decision order and dependency graph

The wizard should ask only for decisions that repository detection cannot
answer and should show the reason each choice is needed:

1. **Inspect:** `visit` detects languages, repository/workspace shape, current
   package and tool managers, existing agent/bot rules, build outputs,
   registries, and relevant configuration. This stage is read-only and
   recommends initialization when no relevant configuration exists, otherwise
   migration.
2. **Choose context:** select universal guidance plus zero or more conditional
   language/tooling profiles. Monorepo and mixed-language contexts compose
   profiles by path rather than forcing one repository-wide language choice.
3. **Choose tool ownership:** pnpm is the workspace/task/update entrypoint;
   mise owns runtime and tool versions, including Node. Native package
   managers own their language dependency manifests and lockfiles. Nub is
   optional only where it fills a tested Node interoperability gap.
4. **Choose secure setup:** select external tools and their platform/integrity
   pins, then decide which package managers use SFW wrappers. This choice
   depends on the selected ecosystems; user credentials, CA keys, and wrapper
   state remain machine-local.
5. **Choose update policy:** select category windows (including the one-day
   and seven-day categories) and exceptions. The generated `pnpm run update`
   orchestrator dispatches to Taze, uv, Cargo, or other selected native
   updaters; native config and lock checks must enforce the same category.
6. **Choose outputs:** select build/release profiles, artifact formats, and a
   compatible subset of targets. Binary artifacts add Packslip metadata;
   registry adapters are enabled only for selected destinations.
7. **Preview and apply:** show a path-by-path diff and explain preserved,
   created, replaced, and conflicting files. Initialization replaces only
   selected managed domains; migration maps recognized settings, asks about
   ambiguous ones, and preserves unknown/custom settings. Apply remains
   explicit and blocked when affected files have uncommitted changes.

The dependency graph is: detection → context composition → tool ownership →
external-tool pins/SFW wrappers → category policy → ecosystem update
adapters/lock validation → build targets → Packslip and selected release
adapters → preview/apply. A downstream option is hidden or marked unavailable
when its prerequisite is absent; the wizard must not leave a partial chain
that looks successfully configured.

### Binary release manifests

Packslip is part of the binary distribution contract. Treat it as signed
release metadata and verification—not as the compiler or archive builder.
For applicable binary releases, publish `packslip.sigstore.json` beside the
artifacts so consumers can verify signer identity, artifact digest, supported
platform, and executable paths without trusting a neighboring checksum file.
Integrate this with the GitHub Releases adapter while preserving the existing
artifact naming/target-subset rules; it complements rather than replaces
GitHub Releases, GHCR/OCI, npm, crates.io, or Homebrew.

Vowen already vendors a dependency-free Packslip verifier for the Jouet bundle
flow (`scripts/setup/vendor/packslip-verify.mjs`), with its source/version and
license recorded under `scripts/setup/vendor/README.md`. Audit whether that
verifier can be shared by the generic binary profile or whether a Packslip
CLI/action is the appropriate publisher/verifier for each release path. Add
tests that reject a mismatched signer, digest, platform, or executable
declaration, and verify generated release metadata against the actual
artifacts.

For bot and agent policies, retain Vowen guidance in the agent's working
context without installing Vowen-specific policy files during a visit. Keep
the repository's agent instructions first; if they conflict with Vowen's
guidance, follow the repository. Do not change project lint/format rules in
visit mode. Hook installation/activation belongs to explicit initialization
or migration plans.

## Existing artifact and registry conventions

Reuse the retained naming contract rather than inventing a new target list:

- Executable/package triplets are the eight `PACK_APP_TRIPLETS`:
  `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-arm64-musl`,
  `linux-x64`, `linux-x64-musl`, `win32-arm64`, and `win32-x64`.
- Native Node addons use a separate NAPI naming domain. The default matrix is
  five targets; recognized extensions also include musl, Windows ARM64, and
  `wasm32-wasi`. Do not count NAPI variants as executable targets.
- npm artifact names use
  `@<scope>/[<name>.][<language>.]<kind>[.<platform>]`, with separate kinds
  for `.exe`, `.node`, and `.wasm`. Cargo package/crate names are explicit
  bindings, not transformations of the dotted npm identity.
- GitHub release assets use the manifest-bound `github-release-assets`
  artifact and `github-release-assets.json`; file basenames, sizes, and
  SHA-256 digests are validated independently of package identity.
- The retained GHCR bundle convention uses a content-addressed
  `build-<input-hash>` OCI index and immutable per-target
  `build-<input-hash>-<target>` manifests.
- Homebrew's retained publisher emits formulae for GitHub release assets and
  pushes to a named tap; the user selected a dedicated tap as the default.

Homebrew's retained publisher renders a formula from GitHub release assets
named `<formula>-<macos|linux>-<arm64|x86_64>`, supports dry-run output, and can
push to an explicit tap. A separate Homebrew consumer already installs pinned
formulae. Reuse these as source material; do not imply that either is active
Vowen profile integration today.

These are existing conventions, not proof that every profile produces eight
executables. The user confirmed that profiles choose compatible subsets.
The implementation must source target sets from the canonical modules and
distinguish executable, NAPI, WASM, and bundle outputs.

## Audit and implementation sequence

1. **Define the managed-file inventory.** Map each selected initialize/migrate
   domain to exact paths; preserve unrelated files and block on affected
   uncommitted changes. Use the existing naming contract and select compatible
   executable target subsets per profile.
2. **Repair distribution integrity (complete).** Make every active catalog
   source available in `dist/`; the new manifest-to-distribution test covers
   `cli/prim` WASM, licenses, chunks, and all other manifest sources.
3. **Integrate the context model.** The v2 schema, ATA validator, path checks,
   and deterministic pure resolver exist. Connect profile/condition layer
   resolution to catalog selection and rendering, then test composition,
   precedence, and reproducible plans independently of the filesystem.
4. **Build the guided migration wizard.** Model prerequisites from workspace
   choice through external-tool pins, SFW wrappers, Taze/soak, and build/release
   profiles. Detect already-satisfied parts; ask only about choices that do not
   map cleanly. Keep user-home secrets, CA material, and wrapper runtime state
   outside the versioned config.
5. **Add lifecycle command contracts.** Add separate `visit`, `init`, and
   `migrate` entrypoints or a clearly specified command grouping. Test parser
   behavior, read-only guarantees, preview/apply boundaries, cancellation,
   stale previews, conflicts, and repeat application.
6. **Add repository detectors and migration adapters.** Start with the
   languages and build systems approved in step 1. Detect manifests and
   existing config without executing project scripts. Keep each adapter
   isolated and test preservation of unknown fields and custom rules.
7. **Add build profiles.** Enforce the confirmed zero-external-runtime-package
   policy. Make the JavaScript/Rolldown policy explicit, including external-import checks,
   reachability/dead-code checks, and packaged artifact validation. Add Rust,
   C/C++, Go, and WASM profiles only with an agreed target and runtime matrix.
   Reuse retained artifact naming rules only after confirming them as active
   policy.
8. **Add release profiles.** Adapt GHCR/OCI, GitHub Releases, npm, crates.io,
   and Homebrew behind registry-specific preview and validation. For binary
   GitHub releases, produce and verify Packslip manifests alongside the
   existing artifact contract. Reuse the retained Homebrew formula
   renderer/tap publisher and release-asset manifest contract where they fit.
   Require explicit publication
   authorization, verify remote state before writes, and test dry-run,
   permissions, retries, and partial-failure recovery with local or mocked
   services.
9. **Integrate hooks, agents, and documentation.** Keep visit read-only;
   make hook installation opt-in; define how Vowen agent policies compose
   with repository-owned bot policies. Update the CLI help, schema docs,
   catalog entries, README, and migration guide together.
10. **Run acceptance suites.** Exercise fresh, existing, mixed-language,
   monorepo, customized, conflicting, and partially migrated fixtures.
   Validate actual compiled artifacts and registry dry-runs, then run lint,
   formatting, and the complete supported test matrix.

## Test matrix

- **Config/resolver unit tests:** valid and invalid schema versions; missing
  and unknown conditions; universal-only selection; each condition;
  multi-condition composition; deterministic ordering; incompatible
  conditions; explicit values versus detector suggestions.
- **Visit tests:** empty repository, each supported ecosystem, mixed-language
  and monorepo fixtures, custom lint and bot rules, malformed manifests, and
  ambiguous detection. Snapshot repository bytes and Git status before and
  after; assert the visit operation itself adds no Vowen policy/config and
  executes no project commands. Separate task work may still edit files or
  create a branch/PR.
- **Initialize tests:** preview leaves the tree unchanged; apply creates only
  selected universal/conditional outputs; hooks stay inactive unless selected;
  repeat apply is unchanged; cancellation and stale-plan handling are safe.
- **Migration tests:** recognized and unsupported source layouts; preservation
  of unknown fields and custom lint/bot rules; conflict reporting; explicit
  resolution; interruption/retry; repeat migration; no writes outside the
  repository and selected Vowen state.
- **Update/soak tests:** `pnpm run update` dispatches only to tools selected
  for detected ecosystems; Taze, uv, and Cargo paths use the configured
  category window; one-day and seven-day categories remain distinct through
  candidate selection, generated config, native install gates, and lock
  validation. Cover Cargo's supported-stable and required-nightly paths.
- **Tool ownership tests:** mise-selected Node and pnpm versions agree with
  project metadata. Verify mise's configured support for `.node-version`,
  `.nvmrc`, and `devEngines.runtime`; do not treat `engines.node` as a runtime
  pin. If Nub is used, verify it consumes the mise-selected Node. Any Nub
  install or network fallback is blocked until lockfile, soak, and firewall
  behavior has been verified.
- **Build tests:** real Rolldown lane; no forbidden runtime imports; package
  side effects preserved; dead paths removed without removing reachable
  behavior; artifact names/counts/targets validated from produced outputs;
  native and WASM binaries execute in their declared runtime.
- **Release tests:** GHCR, GitHub Release, npm, crates.io, and Homebrew
  metadata/asset mapping; no publish on preview; explicit permission gates;
  remote version collision; digest verification; retry and
  partial-publication behavior.
- **Distribution tests:** every manifest source exists in the source catalog
  and packaged catalog; compiled CLI setup works without development-only
  packages; catalog selections such as Prim include their runtime assets.

The current CLI tests use Node's built-in test runner and subprocess Git
fixtures. Keep lifecycle integration tests in that style unless the project
test runner is deliberately changed; do not rely on line coverage as a
substitute for acceptance behavior.

## Remaining decisions

- Build the exact per-profile target subsets from the existing 8-triplet
  executable contract and 5-target default NAPI contract; do not assume all
  profiles emit every target.
- Homebrew/core submission can be considered separately; the initial path is
  the dedicated tap.
- The supplied `socket-wheelhouse-main.zip` contains the legacy schema at
  `.config/repo/socket-wheelhouse-schema.json`, its TypeBox source under
  `template/base/universal/scripts/fleet/socket-wheelhouse-schema.mts`, and a
  schema-v1 example config. Its fields cover repo/build/release shape,
  capabilities, tooling, CI, docs, and test lanes. Map supported fields into
  `.vowen/config.json`, make ambiguous conversions explicit migration choices,
  and report unsupported data rather than silently dropping it.
- Verify the exact cross-language workspace/configuration features supported
  by the pinned pnpm version, then apply them to Python/Rust projects without
  treating pnpm as a replacement for their native dependency managers.
- Verify mise is configured for the repository's Node pin conventions.
  Evaluate Nub only for a remaining compatibility gap; do not maintain two
  Node provisioners by default.
- Keep Nub's package-manager and remote package-run features disabled unless
  separately approved and compatibility tested.
- Define one authoritative version pin per tool when mise and the
  external-tools inventory overlap.

## Confirmed decisions

- Canonical version-controlled config: `.vowen/config.json`, with narrow
  `.gitignore` exceptions for committed policy/ownership files.
- First profile families: JavaScript/TypeScript, Rust, C/C++, Go, production
  WASM, and monorepo/mixed-language composition.
- Lifecycle: visit first; visit recommends initialize when relevant config is
  absent and migrate when relevant config exists. Initialize replaces only
  selected managed tool configuration; migrate preserves it and asks when
  conversion is ambiguous.
- Visit is not Vowen installation: do not alter lint/format configs or add
  Vowen-specific policy files. The agent may work on the user's requested
  branch/PR; project agent instructions win over conflicting Vowen guidance.
- Initialize requires a path-by-path preview, explicit apply, and a clean
  worktree for affected files.
- Zero dependencies means zero external runtime package dependencies;
  JavaScript/TypeScript uses Rolldown, and system/runtime prerequisites are
  declared separately.
- Initialization uses a path-by-path preview, explicit apply, and a clean
  working tree for affected files; only selected managed tool config is
  replaced.
- First release ecosystems: GitHub/GHCR/OCI, GitHub Releases, npm, crates.io,
  and Homebrew via a dedicated tap by default.
- Use Packslip signed release manifests for applicable binary distributions;
  it complements artifact builds and release registries rather than replacing
  them.
- Migration is a wizard over connected choices: pnpm/workspaces, external
  tool pins, mise-managed toolchains, SFW wrappers, and category-aware soak
  policies enforced by each ecosystem's native mechanism where available; the
  update script can invoke Taze, uv, Cargo, or other selected tools. pnpm is
  the broad workspace/tooling preference, and mise owns runtime/tool versions,
  including Node. Nub is optional if it adds interoperability value while
  consuming mise's selected Node; it is not a second Node manager. pnpm
  remains the package/lockfile authority; do not use Nub package installation
  or remote package fallback in this initial scope. uv and Cargo remain
  authoritative for native dependencies and locks.
  Rust uses a Cargo toolchain with native minimum-publish-age support (stable
  when available, otherwise a pinned nightly). Soak durations are
  category-specific, including one-day and seven-day categories, and must stay
  consistent across ecosystem adapters.
- Use the existing eight executable triplets as the supported universe, but
  select a compatible subset per project profile. Keep the NAPI target matrix
  distinct.

## Test work and current evidence

Added a CLI characterization test in `test/vowen/cli-flows.test.mts` proving
that visit-style `inspect` leaves repository-owned lint, bot, and Vowen config
files byte-for-byte unchanged. That focused test passed. `pnpm lint` and
`git diff --check` passed.

The full `pnpm test` run completed 1,741 tests: 1,727 passed, 11 were skipped,
and 3 could not start because `VOWEN_ROLLDOWN_MODULE` and/or
`VOWEN_VITEST_DIR` were not configured. These are existing environment
requirements in native coverage, source-import, and strict-coverage tests;
the failure is not caused by the new characterization test.

The distribution regression test in
`test/vowen/distribution-manifest.test.mts` passed after `pnpm build`; it
checks generated Prim asset mappings and every source path in the packaged
catalog manifest. The build pipeline and `pnpm lint` passed.

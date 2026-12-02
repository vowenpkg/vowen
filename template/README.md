# Vowen repository contexts

`base/universal` is intended to be the default layer for every repository
configured with Vowen. A conditional layer may add material only when its
condition is selected and its files have been explicitly reviewed for
delivery. Universal means every file in the _managed inventory_ applies to
every selected repository; it does not mean copying the source checkout
recursively.

The current universal tree contains 5,032 files (about 28.8 MB). It is not yet
a clean universal baseline. Its main categories are:

| Category                                  | Files | What it contains                                                            |
| ----------------------------------------- | ----: | --------------------------------------------------------------------------- |
| Agent environment (`.claude/`)            | 1,981 | 1,668 hook-package files, 268 skills, commands, rules, agents, and settings |
| Repository automation (`.vowen/scripts/`) | 2,284 | Checks, setup, CI, package, security, release, and other tooling            |
| Tool configuration (`.config/`)           |   350 | Config files and a 309-file Oxlint plugin                                   |
| Documentation (`docs/`)                   |   221 | Agent guidance, development, and design references                          |
| GitHub integration (`.github/`)           |    89 | Actions, workflows, and policy                                              |
| Git hooks (`.git-hooks/`)                 |    64 | Commit and repository checks                                                |
| Tests, patches, and assets                |    38 | Source tests, dependency patches, and images                                |
| Root guidance and settings                |     5 | `AGENTS.md`, `README.md`, and repository dotfiles                           |

These are functional categories, not an inclusion decision. The tree currently
mixes universal guidance with Vowen development tooling, organization-specific
integrations, and language or service capabilities. Some files also contain
Vowen-era names and assumptions. Those items must be classified before they
become deliverable repository files.

The hook tree contains 367 packages, of which 362 are eligible for the current
dispatcher. Their source metadata distinguishes general safety/work-loss
hooks, Vowen convention hooks, and Vowen governance hooks. The target policy
is **core safety hooks in the universal baseline; convention and capability
hooks opt in; Vowen governance stays development-only**. The current core
candidates are not delivered: their dependency closure reaches Vowen scripts,
Git-hook helpers, and external utility modules. They need a reviewed
standalone bundle before they can ship. The Claude settings file enables the
full dispatcher and includes repository-specific settings, so it is not a
safe universal output. The candidate set and its withheld status are recorded
in `inventory.json`.

Likewise, `.vowen/scripts/` is primarily Vowen's own automation, and
`.config/` includes its 309-file Oxlint plugin and build/test
configuration. Treat those as development-only by default; promote only
independently reviewed, dependency-closed capabilities. `.mcp.json`,
organization credentials, and repository-specific GitHub policy remain
receiving-repository-owned. Conditional source directories are not
automatically deliverable merely because their names match a context.

The context inventory is the authority for delivery:

- **Universal** contains only files intended for every selected repository.
- **Conditional** contains only reviewed language, tool, service, and
  repository-shape extensions selected by `.vowen/config.json`.
- **Vowen development** contains tests, build inputs, and source-only tooling
  that help maintain Vowen but are not copied to users.
- **Repository-owned** values, credentials, and organization-specific
  integrations stay with the receiving repository or its machine-local
  configuration.

The renderer must apply the explicit inventory, preview each resulting path,
and report conflicts. Directory membership alone does not grant permission to
copy a file. The conditional source tree currently has 38 files across
`bundles-vendored-deps`, `cargo`, `codeql`, `cpp`, `github-action`,
`github-release`, `go`, `local-assist`, `napi`, `npm`, `prebake`, `rust`, and
`test`. The manifest currently emits the universal EditorConfig and profile
settings from canonical catalog sources. All 38 files remaining under
`base/conditional/` are explicitly excluded: their workflows, scripts, docs,
and build configuration depend on Vowen's own repository layout or services.
The inventory test verifies that selecting a context cannot render those
unreviewed source files.

# Multi-ecosystem soak enforcement

Referenced from the CLAUDE.md soak bullet. The 7-day `minimumReleaseAge` trust
gate is not npm-only: every ecosystem a keel machine installs from is
manifest + lock + soak + fail-closed enforcement. `SOAK_DAYS` in
`scripts/vowen/constants/soak.mts` is the default install-age window; the
explicit update categories in `scripts/vowen/update/categories.mts` can use a
shorter selection window. A selected npm pin younger than the install-age
default gets only an exact, dated `name@version` exception, and transitive
packages keep the default. Warnings don't prevent a compromised system; each
surface below blocks or resolves to a policy-compliant version.

## The invariant

A keel machine (dev laptop, CI runner, or prebaked image) can only acquire a
dependency, tool, or runtime through a committed manifest+lock whose pins a
soak-aware bump tool moved, and every acquisition path verifies integrity
fail-closed. The one deliberate exception: keel-published artifacts (own
provenance pipeline) bypass the window via dated excludes, mirroring
`KEEL_SCOPES`.

## Per-ecosystem enforcement

| Ecosystem     | Manifest + lock                                                    | Soak mechanism                                                                                                                                                                                                    | Enforced by                                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm           | package.json + pnpm-lock.yaml                                      | pnpm `minimumReleaseAge` (minutes) + `.npmrc` default, plus exact dated pnpm exceptions for category-selected pins                                                                                                | Category updater selects the candidate; pnpm enforces the default age on install; parity: `scripts/vowen/check/soak-time-is-consistent.mts`                                                                                            |
| python        | pyproject.toml + uv.lock                                           | `[tool.uv] exclude-newer` plus a lock check using each tool's category window                                                                                                                                     | uv selects under the tool window; `scripts/vowen/setup/security/update.mts` checks registry artifact timestamps in the lock                                                                                                            |
| rust          | Cargo.toml + Cargo.lock                                            | `.cargo/config.toml` min-publish-age (nightly-native; inert on stable, where the LOCK is build-time enforcement and the nightly updater `scripts/vowen/update/cargo.mts` is the only lock-mover)                  | `scripts/vowen/check/cargo-soak-config-is-current.mts`: config parity unconditional, tracked Cargo.lock required with own rust. Repo-only Cargo settings live in optional `.cargo/config.repo.toml`, included by the canonical config. |
| go            | go.mod + go.sum                                                    | none native, so an external gate reads the GOPROXY publish time                                                                                                                                                   | `scripts/vowen/check/go-deps-are-soaked.mts` fails on an under-soak require                                                                                                                                                            |
| brew          | generated `Brewfile` + `scripts/vowen/constants/brew-tap-pins.mts` | one dated tap SHA at least SOAK_DAYS old per tap; every formula version at that SHA is definitionally soaked                                                                                                      | `scripts/vowen/check/brew-install-is-pinned.mts` (offline): Brewfile sync, pin age, no bare installs. Brewfile presence = enrollment; unenrolled repos never redden                                                                    |
| docker images | Dockerfile FROM digests                                            | `scripts/vowen/update/docker.mts` repins only to tags older than the window                                                                                                                                       | `FROM image:tag@sha256:...` pins; prebake gate below                                                                                                                                                                                   |
| ruby          | Gemfile + Gemfile.lock                                             | Bundler `--cooldown <n>`, native as of RubyGems/Bundler 4.0.18 (2026-08-05). Exclusion keys on gem name + version and ignores platform. `--cooldown 0` disables it, which the resolver suggests as a failure hint | NOT YET WIRED - no keel repo ships a Gemfile today. See "Wiring Ruby" below before the first one lands                                                                                                                                |

Every gate no-ops on ecosystem absence (no own go.mod / Cargo.toml /
Brewfile), so the keel-wide cascade never reddens a repo that lacks the
ecosystem. Vendored trees (`upstream/`, `vendor/`, `third_party/`, `deps/`,
`*-bundled`, `*-vendored`) are never "own" manifests (`scripts/vowen/update/_shared.mts`).

## Wiring Ruby

No keel repo ships a Gemfile yet, so this is the shape the first one takes
rather than something already running. Ruby joins as a NATIVE-mechanism
ecosystem, the uv shape rather than the go shape: Bundler enforces the window
itself, so the keel passes the number in and gates parity instead of writing
its own publish-time reader.

<details>
<summary><b>The three-piece wiring</b> - the ruby update lane, the config-parity check, and the receipts to collect before it lands</summary>

1. `scripts/vowen/update/ruby.mts`, the lane and the only pin-mover, alongside
   the cargo and docker lanes. It runs `bundle lock --cooldown <SOAK_DAYS>` so
   the resolver never selects a gem inside the window, and it owns
   `Gemfile.lock` the way `update/cargo.mts` owns `Cargo.lock`.
2. `scripts/vowen/check/ruby-soak-config-is-current.mts`, asserting the repo's
   `bundle config` carries the same window every other surface uses. Same
   parity discipline as `soak-time-is-consistent.mts`: SOAK_DAYS is written
   once and every surface derives from it.
3. Enrollment is Gemfile presence, matching how Brewfile presence enrolls brew.
   A repo with no Gemfile never reddens.

Two things need a receipt before that lands. The unit `--cooldown` takes is not
stated in the 4.0.18 release post or PR #9725 - read it off `bundle-lock(1)` or
the implementation, and do not assume days because uv and pnpm disagree on
units already. And confirm whether a `bundle config` key or `BUNDLE_` variable
sets it, since a flag passed only on the command line is unenforceable for a
developer running bare `bundle install`; that gap is what the check exists to
close.

The sfw shims already route `gem` and `bundler` through the firewall in
wrapper mode (sfw-enterprise), so the install surface is covered. The soak
window is the missing half.

</details>

## The three install surfaces (one manifest set)

- CI: the keel setup action installs brew tools via a depth-1 checkout of the
  pinned tap SHA + `brew bundle install --no-upgrade`; language deps come from
  the committed locks.
- Local dev: `pnpm setup-all` ecosystem steps provision through the same
  artifacts (`setup:brew` pinned bundle, `setup:rust` runs
  `cargo fetch --locked`, `setup:go` runs `go mod download`, `setup:python`
  runs `uv sync --frozen`); local == CI.
- Prebaked images: every `docker/vowen/*.Dockerfile` copies its lock
  before installing and uses the frozen/locked verb;
  `scripts/repo/check/prebakes-install-from-lock.mts` (repo tier) fails an unpinned
  external FROM, an unlocked install verb, or a missing lock COPY.

## Updaters (the only pin-movers)

`pnpm run update` (`update.mts`) runs the ordinary seven-day taze pass, the
one-day JavaScript build category pass, then the keel-owned pass. It records
exact package-version exceptions for pins selected before their seven-day
install age clears. The external-tools and security-tools updaters use the same
category table for candidate selection. It then dry-plans other ecosystems via
`scripts/vowen/update/{brew,cargo,docker,go,node}.mts --soak-days SOAK_DAYS`.
Applying is a deliberate per-ecosystem `--apply` /
`--fix` step because it needs that toolchain + network. The weekly automated
update rides the same chain. Bump tools for the runtime + pins (Node version,
gh-aw action SHAs, Claude plugin SHAs) hold under-soak targets loudly.

## Excludes

`scripts/vowen/constants/soak-excludes.mts` is the one canonical
per-ecosystem list (cargo / go / brew), every entry dated with its reason,
consulted by every gate. npm keeps its existing surfaces (`KEEL_SCOPES`,
pnpm `minimumReleaseAgeExclude` with `# published | removable` annotations).

keel-owned scopes (`@fleet-registry/*`, `@fleet/*`) are blanket
soak-exempt via `.npmrc` `min-release-age-exclude[]` - first-party artifacts
Keel itself publishes, so a same-day bump is NEVER a soak violation and needs
no dated annotation (unlike a third-party emergency exclude). The soak defends
against third-party supply-chain attacks; there is no external attacker on a
registry Keel controls. `minimum-release-age-guard` skips these scopes
(`isKeelOwnedScope`), so never hold or hand-verify a publish date for one.

## Healing

A missing/drifted derived artifact heals through the doctor, never by hand:
`pnpm run fix --all` regenerates a drifted Brewfile (enrolled repos only);
`update/brew.mts --apply` advances tap pins; `update/cargo.mts --apply` moves
Cargo.lock under the nightly gate. Scanner false-positive lesson: text
scanners must not harvest prose. `brew-parse.mts`'s quote-state scanner exists
because echo-hint strings once became "installed tools".

## Rust toolchain

Rust's soak needs cargo's `minimum-release-age`, which only stable cargo lacks
today - so the keel Rust toolchain is pinned to a nightly (`nightly-2026-07-12`
at time of writing) in `rust-toolchain.toml` (the canonical pin), held until a
stable release ships that support. The CLAUDE.md bullet states only the
invariant ("Rust pins the toolchain nightly"); the exact nightly and its
removal condition live here.

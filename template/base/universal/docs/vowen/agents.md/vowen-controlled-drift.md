# Keel-controlled files must never drift from `template/base/universal`

A **keel-controlled** file is one the keel owns byte-for-byte and
distributes to every keel member. There are two distribution channels, and both
read the SAME canonical source (`template/base/universal/**`):

1. **The GitHub-Release bundle.** `scripts/repo/make-publish-bundle.mts`
   collects the byte-canonical mirror (`IDENTICAL_FILES`, from
   `scripts/repo/commit-cascade/manifest/bundle.json`'s `mirror[]`) plus every present
   `OPTIONAL_IDENTICAL_FILES` entry, hashes each, and ships the tarball a member
   fetches with the dep-0 bootstrap.
2. **The commit cascade.** `scripts/repo/commit-cascade` mirrors the same set
   into each member's working tree (delete-and-replace for dir entries, byte-copy
   for file entries), resolving `base` + `kind` (`solo`/`mono`) +
   `overrides/<repo>` per member.

Because both channels derive from `template/base/universal`, the ONLY correct place to
change a keel-controlled file is `template/base/universal/<path>`, then re-cascade.
Editing the root copy directly is drift: the next cascade either overwrites your
edit (best case) or the keel ships a root copy that silently disagrees with
`template/base/universal` (the incident this rule exists to stop: release workflows
`release-github.yml` + `publish-npm.yml` sat as seeded PRESETs whose stale root
copies drifted from the canonical content for weeks because NO check walked
`template/base/universal` to assert every file was classified into a channel).

## Why drift is a bug

A keel-controlled file that drifts breaks the keel's single-source-of-truth
guarantee:

- The release bundle and the cascade can ship DIFFERENT bytes for the same path.
- A member's root copy stops matching what the keel believes it distributes.
- The drift is invisible until a downstream CI break traces back to it.

## How a file is classified

For hybrid files, declare the outer owner and follow
[hybrid marker ownership](hybrid-ownership.md). Cascade-managed files use repo
cutouts; seeded repo-owned files use keel cutouts. A document uses one family.

Every file under `template/base/universal/` MUST be reachable by exactly one channel:

- **`IDENTICAL_FILES` (mirror)** - byte-canonical everywhere; file entries and
  delete-and-replace dir entries in `scripts/repo/commit-cascade/manifest/bundle.json` `mirror[]`.
- **`OPTIONAL_IDENTICAL_FILES`** - byte-canonical _when present_; missing is fine
  (opt-in per member).
- **`PRESET_FILES`** - seeded once from `template/presets/` (sources live there,
  not in `template/base/universal`), then repo-owned.
- **`CONDITIONAL_FILES`** - required when a marker / capability / build-type holds.
- **`EXPECTED_FILES`** - must exist but content varies per repo (`package.json`,
  `CLAUDE.md`, `.gitignore`, …).
- **A carve-out / kind layer / `overrides/<repo>` layer** - the `repo/` tiers and
  per-repo divergences (e.g. the template source's own bundle-cutter
  `release-github.yml` in its per-repo overrides tier).
- **A native handler** - a per-file cascade handler outside the manifest byte
  lists: `.claude/settings.json` (merge-aware `settings-merge`), `README.md`
  (`readme-skeleton-drift`, per-repo content), and `.github/aw/actions-lock.json`
  (gh-aw `gh aw compile` companion, generated + committed per repo).

An unclassified `template/base/universal` file is a defect: it reaches no member and no
release bundle, so it is authored-but-undistributed.

## How to fix drift

1. Edit the canonical file at `template/base/universal/<path>` (never the root copy).
2. Re-cascade: `node scripts/repo/sync.mts <target…>` (or the dogfood self-sync
   `pnpm run dogfood:write`).
3. If a file is genuinely keel-controlled but classified into no channel,
   add it to the right manifest list (mirror for byte-canonical, optional for
   opt-in), the same promotion the release-workflow fix applied.

## Enforcement

- `scripts/vowen/check/vowen-controlled-files-are-classified.mts` - the belt
  scan. Assertion A (blocking) walks `template/base/universal` and fails when any file is
  unclassified. Assertion B (report-only for now) reports a present root copy that
  has drifted from its resolved template source.
- `.claude/hooks/vowen/vowen-drift-guard/` - the write-time twin. Blocks an
  Edit/MultiEdit/Write to a root copy of a byte-controlled path that WOULD drift
  from the resolved template, pointing at `template/base/universal` + the re-cascade.
  Bypass: `Allow keel-drift bypass`.

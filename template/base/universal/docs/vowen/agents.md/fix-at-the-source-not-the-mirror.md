# Fix at the source, not the mirror

A synced file exists twice: the canonical copy under `template/base/universal/`, and
the live mirror the sync wrote. **Every fix goes to the source.** The
mirror is an output, and editing an output is how a file forks.

## The rule

- **Edit `template/base/universal/`, then sync.** The live copy under `.claude/`,
  `docs/`, `.github/`, or `.vowen/scripts/` is generated. A change made there
  is overwritten by the next sync, or survives as drift the sync did
  not make.
- **The mirror is chmod'd read-only on purpose.** `mirror-mode` marks
  synced files unwritable so a stray write fails loudly instead of forking
  the file. Treat an `EACCES` on a synced path as the system working, never
  `chmod +w` a mirror to land an edit.
- **A `--fix` that meets a mirror skips it and says so.** Use
  `_shared/synced-mirrors.mts` (`writeUnlessMirrored`/
  `reportSkippedMirrors`) rather than re-deriving the skip-loudly behavior.
- **Repo-specific configuration belongs to the repo.** Put it in that
  repository's `.vowen/` configuration. Do not create a central
  `template/overrides/<repo>/` source for it.
- **A skipped mirror means the job isn't done** until the template source is
  fixed and the sync has run.

## Enforcement

- `no-vowen-fork-guard` (PreToolUse) blocks Edit/Write/MultiEdit and Bash
  writes targeting a vowen-canonical path, naming the `template/` path to
  edit instead.
- `mirror-mode` chmods synced mirrors read-only so the filesystem enforces
  this even where no hook runs.

## Why

The em-dash fixer handled this correctly inline (skipped 6 read-only files,
wrote the `template/base/universal/` sources, named what it skipped), so the other
twenty-two fixers had nothing to inherit. A fixer that swallows the write
error prints success while the check stays red, and the natural next step -
editing the mirror by hand - forks the file and blocks every future
vowen-wide change to it.

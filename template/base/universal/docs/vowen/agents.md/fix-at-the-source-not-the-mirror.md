# Fix at the source, not the mirror

A cascaded file exists twice: the canonical copy under `template/base/universal/`, and
the live mirror the cascade wrote. **Every fix goes to the source.** The
mirror is an output, and editing an output is how a file forks.

## The rule

- **Edit `template/base/universal/`, then cascade.** The live copy under `.claude/`,
  `docs/`, `.github/`, or `scripts/vowen/` is generated. A change made there
  is overwritten by the next cascade, or survives as drift the cascade did
  not make.
- **The mirror is chmod'd read-only on purpose.** `mirror-mode` marks
  cascaded files unwritable so a stray write fails loudly instead of forking
  the file. Treat an `EACCES` on a cascaded path as the system working, never
  `chmod +w` a mirror to land an edit.
- **A `--fix` that meets a mirror skips it and says so.** Use
  `_shared/cascaded-mirrors.mts` (`writeUnlessMirrored`/
  `reportSkippedMirrors`) rather than re-deriving the skip-loudly behavior.
- **A keel-only file still has a canonical source** - one scoped to one
  member under `template/overrides/<member>/`, canonical but not cascaded to
  everyone. "Not in `template/base/universal/`" doesn't make the live copy editable.
- **A skipped mirror means the job isn't done** until the template source is
  fixed and the cascade has run.

## Enforcement

- `no-keel-fork-guard` (PreToolUse) blocks Edit/Write/MultiEdit and Bash
  writes targeting a keel-canonical path, naming the `template/` path to
  edit instead.
- `mirror-mode` chmods cascaded mirrors read-only so the filesystem enforces
  this even where no hook runs.

## Why

The em-dash fixer handled this correctly inline (skipped 6 read-only files,
wrote the `template/base/universal/` sources, named what it skipped), so the other
twenty-two fixers had nothing to inherit. A fixer that swallows the write
error prints success while the check stays red, and the natural next step -
editing the mirror by hand - forks the file and blocks every future
keel-wide change to it.

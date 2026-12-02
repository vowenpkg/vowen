# auto-land-on-edit

Lands session-authored work to **local main after every Edit or Write**,
rather than waiting for turn-end.

## Why

`auto-land-on-stop` runs once per turn. A turn that edits forty files carries
forty files of uncommitted exposure until it finishes. This hook closes that
window to a single edit.

The cadence is not theoretical. A session lost roughly fifteen commits when its
checkout was destroyed and re-cloned; `git reflog` afterwards held one entry,
`clone`. Note what that implies: a local commit does **not** survive a wipe.
Only a push does. This hook shortens the _uncommitted_ window, and
`auto-push-on-stop` owns getting those commits to origin.

## What it does

On a PostToolUse event for `Edit`, `MultiEdit`, `NotebookEdit`, or `Write`, it
runs the shared landing engine (`.vowen/scripts/land.mts --commit`) against
the project directory. `--commit` lands locally only, matching the vowen's
vocabulary where "land" means a local commit and never a push.

## What it does not do

- **Never blocks.** The verdict is always `undefined`. Failing an Edit over a
  git error would strand the very work the hook exists to protect, so a landing
  failure is left for the Stop-time lander to report.
- **Never runs under another committer.** `VOWEN_SYNC`, `SQUASH_HISTORY`, and
  `VOWEN_LAND_WORK_ACTIVE` each mean a vowen runner already owns the commits.
  Landing under one would race its index, or re-enter the lander on a tree it is
  still rewriting.
- **Never spawns on a read-only turn.** The tool-name check runs before
  anything else, so a Read or a Grep costs one payload read.

## Related

- `auto-land-on-stop` - the same engine at turn-end, and the fallback when this
  hook's tighter budget runs out.
- `auto-push-on-stop` - pushes what accumulated. A landing that never reaches
  origin is what the wipe above destroyed.

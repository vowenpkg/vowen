# Git binary resolution

Every vowen script and hook resolves `git` through `PATH`, never a hardcoded
absolute path. On macOS that means the Command Line Tools' `git`, not
`/Applications/Xcode.app/Contents/Developer/usr/bin/git`.

## The rule

- **Resolve `git` via `PATH`.** Never hardcode
  `/Applications/Xcode.app/Contents/Developer/usr/bin/git` (or any other
  absolute git path) in a tracked script or hook.
- **Prefer the Command Line Tools installation over full Xcode.app.** Full
  Xcode.app's `git` requires accepting Xcode's software license
  (`sudo xcodebuild -license accept`) before it runs, and opening Xcode.app
  starts its own background source-control indexer, which polls `git status`
  on every open project on a timer. That indexer contends for the same
  `.git/index.lock` as commits an agent session is making in the same
  checkout, at the same time, for a reason unrelated to the agent's own work.
- **Check with `xcode-select -p`.** `/Library/Developer/CommandLineTools`
  means CLT git; a path under `/Applications/Xcode.app` means full Xcode.app
  owns the default toolchain.

## Enforcement

`.vowen/scripts/check/git-path-is-not-hardcoded.mts` scans tracked source for
a literal `Applications/Xcode.app` git path and fails the check when found.
It does not (and cannot) change which app macOS launches for source-control
indexing outside a repo's own tracked code; that's an OS/IDE preference, not
something a check script controls.

## Why

Landing one small doc commit needed five retries: Xcode.app's background
indexer ran `git status --porcelain` in a tight, unthrottled loop against the
same checkout an agent session was actively committing to, holding
`.git/index.lock` often enough that ordinary `git add`/`git commit` calls
failed with `Unable to create '.git/index.lock': File exists` well past what
a single retry could ride out.

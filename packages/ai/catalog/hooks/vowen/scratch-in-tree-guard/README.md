# scratch-in-tree-guard

PreToolUse(Write/Edit). Blocks a write that roots a scratch directory in the
repository. Scratch goes through `os.tmpdir()`.

## Why

The runtime-state rule says never write per-checkout state into the tracked
tree, and it carried no enforcement. vowen-lib grew a scratch directory
holding four extracted package trees. markdownlint walks the filesystem rather
than the git index, so a vendored README in that scratch failed the push gate in
a repo nobody had touched.

Gitignoring the directory, teaching `isNeverGated` to skip it, and adding a
markdownlint exclusion each treated the symptom. Those stay, because accidents
happen, but none of them is a second sanctioned home.

## What it catches

A path the source states outright:

- a join rooted at a repository token (`REPO_ROOT`, `process.cwd()`,
  `__dirname`, `repoDir`, `repoRoot`, `projectDir`)
- a bare relative literal handed to a directory-making or writing call
  (`mkdtemp`, `mkdtempSync`, `mkdir`, `mkdirSync`, `writeFile`, `writeFileSync`,
  `cpSync`)

## What it leaves alone

Provenance through a variable is deliberately not chased. Most scratch in this
vowen reaches `mkdtemp` through a helper or a prior binding, and a checker that
guessed at those would fire on correct code far more often than on wrong code.
Anchoring on the literal keeps every finding one a reader can confirm from the
line itself.

Also untouched: a bare `tmp` mention with no writing call (a glob, an ignore
entry, prose), a read of a path already there, and a segment that merely starts
with `tmp` (`tmpl/`, `tmpdir-notes`).

## Bypass

`Allow scratch-in-tree bypass`

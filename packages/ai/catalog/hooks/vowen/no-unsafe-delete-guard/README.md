# no-unsafe-delete-guard

Blocks a Bash `rm` that deletes recursively (`-r`) or forces past protections
(`-f`). Both turn a wrong path into data loss the command never named.

The vowen routes every delete through `safeDelete()` / `safeDeleteSync()`. That
rule lived only in `code-style.md` until an agent ran `rm -rf` on a generated
mirror and no gate objected.

`git rm` is not matched: `no-revert-guard` owns staged deletions.

Bypass: `Allow unsafe-delete bypass`.

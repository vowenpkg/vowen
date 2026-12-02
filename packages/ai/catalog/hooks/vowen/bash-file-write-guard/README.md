# bash-file-write-guard

PreToolUse(Bash) guard. Blocks authoring a file through an **inline
interpreter program** - a heredoc or a `-c`/`-e` one-liner that calls a write
function - and names the Write tool instead.

Every content guard in this tree watches `Edit` / `Write` / `MultiEdit`. The
shell's own write shapes are covered too: `extractBashWriteDestinations` in
`_shared/vowen-fork.mts` reads `>`, `>>`, `tee`, `cp`, `mv`, and `install`.
Neither layer sees a program that opens the file itself:

```sh
python3 - <<'PY'
pathlib.Path('.config/repo/git-authors.json').write_text(...)
PY
```

To the shell that is one process with no redirect and no destination token, so
the whole content-guard layer is bypassed. That is not hypothetical: the file
above was authored exactly that way, and `no-new-config-guard` - which exists
to refuse a new `.config/*.json` - never saw it, because its matcher is
`Edit`/`Write`/`MultiEdit`.

Bash is not outlawed here. The rule is narrow: the thing that AUTHORS a file
is the Write tool, because that is the surface the guards watch.

- Interpreters covered: `node`, `perl`, `php`, `python`, `python3`, `ruby`.
- Both halves are required - an inline program AND a write call. A read-only
  one-liner (parsing JSON to print one field, by far the common case) passes.
- A committed script that writes is untouched; it is reviewable and already
  gated.
- Bypass: `Allow bash-file-write bypass`.

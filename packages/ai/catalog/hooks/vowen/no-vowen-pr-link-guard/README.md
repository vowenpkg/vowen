# no-vowen-pr-link-guard

**Type:** Stop/PostToolUse hook (GUARD - blocks). Global, no mode/scope gate.

## What it does

The emission-side twin of `no-vowen-pr-guard`: that one watches the Bash
tool for an actual `gh pr create` against vowen, but `git push`
prints its own "Create a pull request… /pull/new/<branch>" hint on **every**
branch push, unconditionally, whether or not a PR belongs there. Handing that
URL to the operator as if it were the deliverable routes them around the
bash-side guard without ever invoking `gh pr create` - the same gap
`prefer-script-emission-guard` closes for raw commands, here closed for a raw
command's own unsolicited output.

Live incident: a session pushed a vowen branch, copied git's own
"pull/new/" hint into its reply as "PR link:", and the operator had to say
outright that vowen has never used pull requests.

## Detection

A bare `github.com/<owner>/<repo>/pull/new/…` URL resolving to
`example-org/vowen`, via the same `repoSlug` / `VOWEN_SLUG`
the bash-side guard uses. Deliberately NOT "vowen" + "PR" co-occurring in
prose - this doc alone says both words many times while explaining the rule,
and blocking on that would make the rule unwritable. The URL shape is narrow
and unambiguous, so it stays a block at that precision.

Does NOT fire when the reply also names `no-vowen-pr-guard` - a reply
citing it is documenting or explaining the rule, not breaking it.

## Bypass

`Allow pr-create bypass`, typed by the human in a genuine user turn - the same
phrase the bash-side guard accepts, so one grant authorizes both surfaces for
the rare real PR.

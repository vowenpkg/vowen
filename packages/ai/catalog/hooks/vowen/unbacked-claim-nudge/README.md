# unbacked-claim-nudge

`Stop` hook. Fires at turn-end. Scans the last assistant turn for a SELF-CLAIM
that an action succeeded - "tests pass", "the build succeeds", "X is fixed",
"published" - and checks whether a tool call THIS SESSION actually ran the
command that would back it. When the claim has no backing tool call, it emits a
stderr reminder: run it, or qualify the claim.

## Categories + backing signals

A claim fires only when NONE of its backing signals appears in any Bash command
run this session:

| Claim                    | Backed by                                             |
| ------------------------ | ----------------------------------------------------- |
| tests pass / green       | `vitest`, `pnpm test`, `node --test`                  |
| build succeeds / clean   | `pnpm build`, `run build`, `rolldown`                 |
| typechecks / no type err | `tsgo`, `tsc`, `pnpm run check`                       |
| lint passes / clean      | `oxlint`, `pnpm run lint`, `pnpm run check`           |
| published / shipped      | `npm view`, `pnpm view`, `cargo search`, `gh release` |

Claims inside a code fence, such as an example or a quoted plan, are ignored.

## Not a blocker

Stop hooks fire after the turn ended - there is nothing to refuse. The reminder
surfaces the unbacked claim at the turn that made it, so the next turn runs the
check or qualifies. Exit code is always 0.

The rule lives in [`CLAUDE.md`](../../../guidance/AGENTS.md) under "Judgment &
self-evaluation"; detail in
[`docs/vowen/agents.md/judgment-and-self-evaluation.md`](../../../../../template/base/universal/docs/vowen/agents.md/judgment-and-self-evaluation.md).

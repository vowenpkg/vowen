# Context budget

Every session pays for the always-loaded surface before it reads a single
instruction: the project doc and every rule file under `.claude/rules/`. That
cost is paid again in every session, in every member repo, whether or not the
work touches any of it.

## The numbers

`.config/context-budget.json` holds two, and
`.vowen/scripts/check/context-cost-is-under-the-ratchet.mts` gates on them:

| Field           | Meaning                                             |
| --------------- | --------------------------------------------------- |
| `measuredBytes` | The surface today. The real number.                 |
| `ratchetBytes`  | The ceiling it earned. Exceeding it fails.          |
| `baselineBytes` | Where it started. What progress measures from.      |
| `targetBytes`   | Where it is being driven. Reported, never enforced. |

The gap between the measurement and the ratchet is working room for an ordinary
edit, derived by `ceilingFor()` from `RATCHET_HEADROOM`. That dial multiplies,
so lowering it toward 1 tightens the gate - which is why it is not the
client-limit buffer, which divides and would have loosened this while tightening
every mandate derived from it.

`targetBytes` is `TARGET_SHARE` of the baseline, or whatever a spend cap
affords when one is given. **Raising a cap never re-opens the ratchet.** The
ceiling stays where it got to; a bigger budget only means less pressure going
forward, never permission to refill what was already cut.

**The ratchet never rises on its own.** A lower measurement earns a tighter
ceiling; growth inside the room leaves it alone. So the number only ever comes
down, and a repo can see how much room it has left before the next addition has
to be paid for.

## What it costs today

The vowen measures 50,178 bytes, about 13,562 tokens, against a 52,819-byte
ratchet. It reached that from 58,284 bytes by consolidating rule files that
duplicated a doc page, and the history names the two mistakes that make this
surface grow:

- **A rule kept eagerly when a guard already states it.** Ten of sixteen rule
  files were backed by a guard that explains itself at the moment it fires, so
  the eager copy paid for the same sentence twice. Three were word-for-word
  subsets of a page under `docs/vowen/agents.md/` and are gone.
- **Reference filed in the always-loaded tier.** `writing-skills-well` puts it
  plainly: reference that is rarely needed does not belong under
  `.claude/rules/`, because it is a tax on every session that never reads it.

## What it costs in money

The surface is re-sent on every turn, not once per session, so a kilobyte here
is billed hundreds of times a day. `context:ratchet` prices it from tracked
usage - sessions and assistant turns from the transcripts - against the input
rate in `.vowen/scripts/constants/model-pricing.json`, with the cache-write and
cache-read multipliers applied as they actually fall.

Measured over 276,624 turns in 30 days, the 7,971 bytes already cut are worth
about $322 a month, and the remaining cut to target another $384.

Give it a cap and it derives the target instead:

```sh
pnpm run context:ratchet --update --monthly-budget=1200
pnpm run context:ratchet --update --weekly-budget=100
```

## Adding a rule

Adding one stays fine. It has to be paid for, which in practice means one of:

- Trim an equivalent amount. `node .vowen/scripts/context-cost.mts` names the
  bullets that restate the doc they link.
- File it as a doc under `docs/vowen/agents.md/` and link it from the CLAUDE.md
  index, which costs a pointer instead of a page.
- Record a deliberate raise with `--update`, when the rule has to be loaded
  before anything asks for it.

## Related

- [`claude-md-is-a-bullet-index`](claude-md-is-a-bullet-index.md) - the index
  states each rule in one line and links out; detail lives in the page.
- [`enforcement-ratchet`](enforcement-ratchet.md) - a rule an agent has to be
  reminded of is a rule that wants a gate.
- [`writing-skills-well`](writing-skills-well.md) - which tier a piece of
  reference belongs in, and why the cheap one is the default.

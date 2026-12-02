A Stop nudge enforcing the operator's goal discipline: every working session
carries a measurable, achievable, scoped, timeboxed goal.

## Contract

The session registers `.claude/plans/<name>.md` (see plan-storage doctrine)
with:

```md
dod: pnpm view @vowen/cli version # green output = done
dod-expect: 0.1.0
timebox: 30m
paths: .vowen/scripts/npm/, .config/repo/
```

## Nudges (never blocks)

1. **No goal** - the last assistant turn shows forward-work intent and no plan
   was touched within the 6-hour session window: register the plan.
2. **Timebox elapsed** - the newest plan's `timebox` expired with no green DoD
   note: run the DoD check or close the goal.

## Deliberately out of scope (v1)

Off-plan path detection, which the claims ledger owns, and tangent
classification. The hook stays stateless and read-only.

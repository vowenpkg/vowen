---
name: measuring-ecosystem-impact
description: Rank npm packages by ecosystem reach and measure override impact.
user-invocable: true
allowed-tools: Bash(node:*), Bash(pnpm run:*), Read, Grep, Glob
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# measuring-ecosystem-impact

Decide which npm packages deserve a hardened drop-in, and how much an override actually buys. All the work is in `.vowen/scripts/measure-ecosystem-impact.mts` - this skill exists to run it and to stop the two misreadings that make its output dangerous.

## When to invoke

- Choosing the next wave of Vowen package ports.
- Justifying (or retiring) an existing override: what does it still remove?
- Any claim of the form "porting X will collapse Y" - measure before asserting.

## Skip when

- The question is "is this package popular" alone. That is a rank lookup, not a cut simulation.
- There is no network and no populated cache (`.cache/vowen/ecosystem-impact-deps.json`). Run once online first.

## Run it

```bash
node .vowen/scripts/measure-ecosystem-impact.mts --help

# Rank + cut for a candidate set, given what is already overridden.
node .vowen/scripts/measure-ecosystem-impact.mts \
  --targets get-intrinsic,call-bound,get-proto,dunder-proto,math-intrinsics \
  --overridden is-data-view,own-keys,es-to-primitive \
  --root-count 250

# Machine-readable, for a report or a diff between waves.
node .vowen/scripts/measure-ecosystem-impact.mts --targets <list> --json
```

## Reading the result - the two traps

Both traps, and the measured es-abstract case that produced them, are written up in `docs/vowen/agents.md/ecosystem-impact-measurement.md`.

## Report the finding

State, in this order: the root set, the rank, the before→after with the percentage, the surviving gateways, and the clique verdict. A finding missing the gateways or the root set is not reportable.

# Name it, then fix it or record it

If you can describe leftover work precisely enough to write it in a reply, you
have already done the expensive part. **Do it, or leave an explicit
follow-up.** Never both name it and drop it.

## The rule

- Keep feature work in the foreground. Assign test-failure repairs to a tracked background task, following [feature completeness](../../../../template/base/universal/docs/vowen/agents.md/feature-completeness.md).
- **Naming residue is the expensive half.** Finding a stale header, a
  dangling reference, a half-applied rename - that's the work. Writing "there
  is a stale header here" and stopping throws it away: the next session
  re-derives the same finding cold.
- **The next session is almost always this one.** The work gets done anyway;
  the only question is now, with context fresh, or later at full price.
- **Prefer doing it.** A named residue is usually smaller than the sentence
  describing it.
- **When you cannot, leave a handle:** an explicit `Follow-up:`/`Next:` line
  or a `- [ ]` item naming the file and the change. "Worth looking at
  sometime" is not a handle.
- **A blocker is not a deferral.** "I cannot land this because the sync
  refuses on a dirty template" names a concrete obstacle and is fine. "I am
  not starting another cycle for this" is a choice and needs a handle.

## Enforcement

- `deferred-residue-guard` (Stop hook) blocks a turn-end reply that names
  leftover work with neither a fix nor a follow-up marker.

## Why

A turn ended naming a stale `@file` header as residue "not worth another
cycle" - accurate, specific, and dropped. It took a follow-up round trip to
spend thirty seconds on what the sentence announcing the deferral had already
cost more than.

Related: [`preflight-before-the-gate`](preflight-before-the-gate.md) is the
same economics one step earlier.

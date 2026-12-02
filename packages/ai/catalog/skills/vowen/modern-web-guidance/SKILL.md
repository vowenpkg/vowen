---
name: modern-web-guidance
description: Apply modern browser guidance to web UI changes and verify the result in a real browser.
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# Modern Web Guidance

Use this when implementing or modernizing browser UI, especially for layout shift,
performance, reduced motion, color scheme, or dialog focus behavior.

1. Read the relevant checklist in [modern-web-checklist.md](references/modern-web-checklist.md).
2. If `agent-browser` is installed, load its version-matched instructions with
   `agent-browser skills get modern-web-guidance`. Retrieve current Chrome guidance
   only for a specific issue the checklist does not cover.
3. Record a baseline for measurable behavior before changing it. Apply only the
   applicable recommendations and keep fallbacks for unsupported features.
4. Verify the built page in a real browser. Check each changed behavior and compare
   performance metrics with the baseline; do not claim a fix based on source inspection.
5. Report the browser evidence and any remaining limitations.

For broader design decisions, use [designing-interfaces](../designing-interfaces/SKILL.md).
For implementation and component craft, use
[improving-web-interfaces](../improving-web-interfaces/SKILL.md).
For browser regression coverage, use [testing-web-interfaces](../testing-web-interfaces/SKILL.md).

## Reference

- [Modern web checklist](references/modern-web-checklist.md)

# Semantic tone analysis

Semantic tone analysis is off by default. Each surface needs a user-level transmission opt-in, and repository settings cannot grant that consent.

The analyzer sends eligible selected prose through the TypeSafe loopback adapter. It excludes code fences, quotations, transcripts, secrets, private paths, and tool output.

Run `pnpm run prose tone --surface documentation --file <path>` for a manual review. Run `pnpm run prose tone doctor` to inspect provider and consent readiness.

Deterministic prose and ASD-STE100 checks remain authoritative. Semantic results cannot certify compliance, rewrite text, publish content, or block a reply.

Manual and shadow modes never remind. Advisory reminders require a calibrated surface. The Stop hook runs after emission and cannot replace or resend the reply.

The Stop hook claims each session turn in the shared state database before evaluation. A missing identity or unavailable state database skips semantic advice.

The JEVibe Check design reference was inspected at commit [`8c6ab8837265b762699dc6b4a130f9a9a369fd89`](https://github.com/sriganesh/jevibe-check/commit/8c6ab8837265b762699dc6b4a130f9a9a369fd89).

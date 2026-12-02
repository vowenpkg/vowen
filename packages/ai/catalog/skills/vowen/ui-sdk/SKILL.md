---
name: ui-sdk
description: Build framework components with UI SDK behaviors or expose UI state safely to agents.
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# UI SDK

Use when a web project adopts UI SDK for accessible component behaviors, custom
primitives, or an agent-readable interface. UI SDK is beta; check the target
project's installed version and docs before relying on an API.

1. Read [integration guidance](references/integration.md) and inspect the target
   framework, existing component system, package manager, and installed SDK version.
2. Prefer the upstream `ui-sdk` skill installed in the target app with
   `npx skills@latest add vercel-labs/ui --skill ui-sdk`. If the project does not
   use skill files, read `node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md`.
3. Follow the package-local docs for the installed version. Keep existing design
   tokens and shadcn conventions; UI SDK supplies behaviors and components, not a
   replacement visual system.
4. Verify keyboard, focus, ARIA, and state behavior in the app. If an agent bridge
   is requested, explicitly constrain its actions and verify refusals as well as
   permitted interactions.

For direction and visual decisions, use
[designing-interfaces](../designing-interfaces/SKILL.md). For web platform
verification, use [modern-web-guidance](../modern-web-guidance/SKILL.md). For
component implementation craft, use
[improving-web-interfaces](../improving-web-interfaces/SKILL.md).

## Reference

- [Integration guidance](references/integration.md)

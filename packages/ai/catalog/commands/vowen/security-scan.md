---
description: Run AgentShield, Zizmor, SkillSpector, and dependency checks, then prepare a graded security report
---

Run the `scanning-security` skill. It checks Claude configuration, GitHub Actions, every nested skill directory, and Homebrew dependencies. SkillSpector runs without LLM analysis and queries OSV.dev for dependency advisories.

For a quick manual run without the full pipeline: `pnpm run security`

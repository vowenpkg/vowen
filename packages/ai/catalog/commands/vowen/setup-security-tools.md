---
description: Install Vowen security tools and configure the local API token. Run /setup-repo for the full onboarding wizard.
---

Install Vowen's local security tools and configure the API token.

## What this sets up

AgentShield, Zizmor, TruffleHog, Trivy, OpenGrep, SkillSpector, uv, and the
native messaging host. The API token is stored in the OS keychain.

Package-manager PURL Guard shims are configured separately by the local tool
bootstrap:

```sh
node .vowen/scripts/setup/tools.mts
```

## Run security setup

```sh
node .vowen/scripts/setup/security/run.mts
```

Use `/setup-token` to configure only the token, or `/setup-repo` for the full
onboarding workflow. Setup is safe to rerun.

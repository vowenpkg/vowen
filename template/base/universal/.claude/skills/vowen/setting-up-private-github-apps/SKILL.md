---
name: setting-up-private-github-apps
description: Guide an operator through least-privilege private GitHub Release and PR App setup.
user-invocable: true
---

# Setting up private GitHub Apps

Use this skill when an operator wants separate GitHub Apps for release and PR
automation. Read the setup guide first:

[`docs/vowen/development/private-github-apps.md`](../../../../docs/vowen/development/private-github-apps.md)

## Process

1. Identify the organization or personal account that owns the repositories.
2. Ask which repositories and workflow actions need access. Map each API call
   to one permission before recommending a setting.
3. Explain that App visibility, App ID, OAuth Client ID, installation ID, and
   private key are separate concepts.
4. Give the operator the matching setup steps from the guide.
5. If a supported GitHub UI is available, inspect and report the settings only
   after the operator selects the target account and App.
6. Store credentials only through the repository's protected credential
   manager. Never read a private key into model context or place one in a file.
7. Verify the permission summary and repository installation scope. Report
   missing access as an explicit operator step.

Do not create or rotate private keys, install an App, change organization
policy, or submit settings without the operator's confirmation. Do not request
organization-wide access when selected-repository access is enough.

This skill guides an agent that already has an approved GitHub UI or API
connection. It does not add mouse, keyboard, or desktop control to ODAI.

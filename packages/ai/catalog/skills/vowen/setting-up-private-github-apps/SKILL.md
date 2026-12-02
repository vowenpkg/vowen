---
name: setting-up-private-github-apps
description: Guide an operator through least-privilege private GitHub Release and PR App setup.
user-invocable: true
model: claude-haiku-4-5
effort: low
metadata:
  internal: 'true'
---

# Setting up private GitHub Apps

Use this skill when an operator wants separate GitHub Apps for release and PR
automation. Read the setup guide first:

[`docs/vowen/development/private-github-apps.md`](../../../../../../template/base/universal/docs/vowen/development/private-github-apps.md)

## Process

1. Identify the organization or personal account that owns the repositories.
2. Ask which repositories and workflow actions need access. Map each API call
   to one permission before recommending a setting.
3. Explain that App visibility, App ID, OAuth Client ID, installation ID, and
   private key are separate concepts.
4. Use the registration helper below for the default PR and Release permissions.
   Follow the guide to create the owner-avatar badge and match its background.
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
connection. It does not add mouse, keyboard, or desktop control to AIAH.

## Register with agent-browser

Run the skill’s `scripts/register.mts` with Node and agent-browser on PATH.
From a Vowen checkout:

```sh
helper=packages/ai/catalog/skills/vowen/setting-up-private-github-apps/scripts/register.mts
pnpm exec node "$helper" --open
```

The helper asks for the repository, bot role and owner type in a terminal.
It opens a new tab in the running Chrome session so the operator can use
their enabled password manager or passkey. If automatic attachment fails,
supply the browser’s CDP endpoint with `--cdp ENDPOINT --session SESSION`
when opening, or select an already connected session with `--session SESSION`.
Use the same session for submission. Complete any GitHub sign-in in Chrome.

For unattended input, pass `--repo OWNER/REPO --role pr` or `--role release`.
Add `--organization` for an organization. Supply `--name APP_NAME` if the
default exceeds GitHub’s length limit or is taken. Omitting both `--open`
and `--submit` prints the URL for review or use in an extension-controlled tab.

After reviewing the account, permissions and visibility and obtaining approval,
repeat the invocation with `--submit` in place of `--open`. Supply the same
repository, role, owner type and optional name. Repeat for the other role.
Follow the guide for badge upload, repository installation and credential setup.

## Repeatable browser steps

Before using the Browse extension, run the updater from the Vowen checkout:

```sh
node scripts/update/opencode/browse/update.mts
```

<details><summary><b>Registration, installation, badge, and credential commands</b></summary>

If Chrome attachment needs an explicit endpoint, pass `--cdp ENDPOINT`.
Use `--refresh` to exercise Chrome’s profile-wide extension update check
even when Browse already matches its Chrome Web Store version.

Run these from the Vowen checkout. Replace OWNER/REPO and APP_SLUG with the
target repository and the slug shown in GitHub's App settings URL.

```sh
scripts=packages/ai/catalog/skills/vowen/setting-up-private-github-apps/scripts
node "$scripts/register.mts" --browse --repo OWNER/REPO --role pr --open
node "$scripts/register.mts" --browse --repo OWNER/REPO --role pr --tab TAB_ID --submit
node "$scripts/install.mts" --repo OWNER/REPO --app APP_SLUG
node "$scripts/prepare-badge.mts" --owner OWNER --out bot-avatar.png
node "$scripts/badge.mts" --app APP_SLUG
```

The Browse variant uses the paired OpenCode Browse extension and prints a tab ID
for sign-in and review. Use the ID from opening the form when submitting. The
installation helper recognizes an existing installation. For a new one it
opens the owning account's form and filters the repository picker. Choose the
exact match and review permissions before clicking **Install**.

The badge helper reads the current background color by default. The preparation script uses a scratch browser to render the owner’s photo with the SVG overlay at 56% of the badge width with a 6 px white silhouette contour on a 200 px badge. It scores the upper-right and lower-right silhouettes for edges and contrast with the background, places the robot in the quieter corner (lower right on a tie), and prints the placement and suggested hex color. Review the PNG, then rerun the badge helper with `--apply --png FILE --color '#rrggbb'`.
The file must be accessible within Browse's configured file roots. The helper
uploads it, accepts the crop, sets the color, and reloads to verify the saved
value. For organization Apps, use `--organization` on registration and install,
and `--organization OWNER` on badge commands.

For credential setup and read-only permission inspection, follow the protected
credential commands in the guide. For local UI screenshots and recordings,
use Vowen's separate rendering-chromium-to-png and recording-ui-walkthroughs
skills with their scratch browser sessions.

</details>

## Run both roles

From Vowen, use the setup command to inspect the signed-in account, both
registrations, saved logos and background colors, and repository credential
names. Supply the keys to verify each installation's exact repository and
permissions with a short-lived token. The command revokes the token after
verification.

```sh
scripts=packages/ai/catalog/skills/vowen/setting-up-private-github-apps/scripts
node "$scripts/setup.mts" --repo OWNER/REPO --prefix AIAH \
  --pr-pem /path/to/pr.pem --release-pem /path/to/release.pem
```

After reviewing the intended changes, add `--apply` to create missing Apps,
install them, deploy the SVG-based badge, and configure missing bindings. The
prefix selects the workflow's variable and secret names. To generate missing
credentials instead of supplying keys, add `--generate-keys-in DIRECTORY`
with the paired Chrome profile's local downloads directory. Keep downloaded
keys in protected storage. Existing secret values are write-only on GitHub.
Presence and verification with a supplied key are reported separately.

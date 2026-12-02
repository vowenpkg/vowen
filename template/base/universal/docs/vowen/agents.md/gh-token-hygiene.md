# gh token hygiene

GitHub CLI auth tokens are the highest-blast-radius credential most developers carry. The Nx Console supply-chain compromise exfiltrated `~/.config/gh/hosts.yml` and used the token against the GitHub API within 74 seconds of malware execution. Fnox protects the copy used by vowen commands. The hook enforces the 8-hour idle cap, stored-credential read checks, and workflow-scope gate; `auth-rotation-nudge` handles non-gh CLIs like npm/pnpm/gcloud/docker/vault.

## 1. Fnox-protected copy and expiring CLI tokens

`gh` keeps its native GitHub login in its configured storage. Vowen does
not rewrite `~/.config/gh/hosts.yml` or run `gh auth login --with-token` to
move the token. This preserves the storage contract owned by `gh`.

New `gh` logins issue expiring user-to-server tokens (`ghu_*`) backed by a
refresh token that `gh` manages in its native keyring. When a script needs a
CLI access token, retrieve it on demand with `gh auth token` instead of caching
it. Do not copy a `ghu_*` token into Fnox or cache it in memory for eight
hours. A static `GH_TOKEN` copy expires and stops `gh` from running its native
auto-refresh.

Run GitHub commands with `pnpm gh <args>`. For non-expiring tokens, the wrapper
asks Fnox for the protected GitHub credential. For expiring `ghu_*` tokens,
vowen keeps the credential in `gh`'s native store so `gh` refreshes it
automatically. Run `pnpm gh status` to check login, `pnpm gh login` to repair
it through the attended browser flow, and `pnpm gh logout` to end the native
login. Never handle tokens directly.

All GitHub writes must use this wrapper, including REST and GraphQL mutations.
Connectors are read-only. See [PR review comments](pr-review-comments.md) for
formal review states, inline suggestions, thread resolution, and comment hiding.

Select each App credential pair by its verified installation grants and repository access, not its title. Permission inspection does not change grants or prove access to a selected repository.

## 2. Standing scopes and dispatch approval

`pnpm gh login` requests `read:org`, `read:packages`, and `workflow` for vowen work. These scopes support repository inspection, package reads, and release workflow dispatch. `pnpm gh status` reports the scopes read from the active token.

Direct `gh workflow run`, `gh workflow dispatch`, and workflow-dispatch API calls still require per-use approval and physical presence:

1. Type `Allow workflow-scope bypass` in chat.
2. Run `gh auth refresh -h github.com -s workflow`. Complete the OS-level authentication step:
   - **Touch ID** if `pam_tid.so` is in `/etc/pam.d/sudo_local` (recommended setup; see below)
   - **Password dialog** via `osascript` validated against your user account, otherwise
3. After authentication, the hook records `~/.claude/gh-workflow-grant`. Run one dispatch.
4. The hook deletes the grant file immediately after letting the dispatch through.
5. To dispatch again, type a fresh bypass phrase and repeat the authentication step.

The standing scope supports release automation. It does not authorize a direct workflow dispatch. The hook requires a fresh phrase and physical presence for each direct dispatch.

### Touch ID setup (one-time, recommended on macOS Sonoma+)

```sh
sudo tee /etc/pam.d/sudo_local <<'EOF'
auth       sufficient     pam_tid.so
EOF
```

> **Copy-paste verbatim.** The closing `EOF` must start at column 0 (no leading whitespace), or the heredoc never terminates and your shell hangs waiting for input. The body lines (`auth ... pam_tid.so`) get written to `tee` as-is. If you indented this block when transcribing it, strip the indent before running.

After this, every bypass-authorized refresh pops a Touch ID dialog. No password typing.

> **MDM-managed machines (iru / Jamf / Mosyle / Kandji):** the osascript password-dialog fallback is typically blocked by org policy ("Process Blocked: osascript"). On these boxes Touch ID is the **only** working physical-presence path. The hook detects the block via a cheap headless probe and skips the dialog automatically (no toast spam); the error message points back to this Touch ID setup. If your Mac doesn't have Touch ID hardware AND your org blocks osascript, the workflow-scope path is effectively closed - flag that with IT or use a non-MDM machine for releases.

<details>
<summary><b>PAM configuration</b> - the tee command line by line, why the control flag is sufficient rather than required or requisite, why not to edit /etc/pam.d/sudo directly, verifying with sudo -k then sudo -v, and undoing the change</summary>

#### What the command does, line by line

- **`sudo tee /etc/pam.d/sudo_local`**: writes to `/etc/pam.d/sudo_local`, which requires root privileges. `sudo tee` is the canonical pattern for "write a file as root from a normal shell". `tee` reads stdin and writes it to the file; `sudo` elevates `tee` so it can write into `/etc/pam.d/`. (Plain shell redirection `> /etc/pam.d/sudo_local` wouldn't work; the redirection happens in your unprivileged shell BEFORE sudo runs.) The very first `sudo` invocation here is the bootstrap one. Touch ID isn't configured yet, so this one prompts for your password the conventional way. Every sudo invocation after this point gets the Touch ID option.

- **`/etc/pam.d/sudo_local`**: the official macOS extension point for sudo PAM configuration, introduced in macOS Sonoma (14). Apple created it so users can layer auth methods on sudo without modifying `/etc/pam.d/sudo` (which is replaced on every macOS update). The main `/etc/pam.d/sudo` file's first line is `auth include sudo_local`, which pulls in whatever you put here. The file doesn't exist by default; creating it is what enables the extension.

- **`<<'EOF' ... EOF`**: a [heredoc](https://en.wikipedia.org/wiki/Here_document). Everything between the two `EOF` markers becomes stdin for `tee`. The single quotes around the first `'EOF'` disable shell variable / backtick expansion inside the body. `$foo` and ` `` ` ` ` stay literal. Conservative default for config files.

- **`auth       sufficient     pam_tid.so`**: the PAM directive. Three space-separated fields:
  - **`auth`**: the module-type. PAM stacks are split into `auth`, `account`, `password`, and `session`; only `auth` modules participate in the "prove who you are" phase that sudo cares about.
  - **`sufficient`**: the control flag. PAM evaluates auth modules top-to-bottom; `sufficient` means "if this module succeeds, the whole stack succeeds and stop here; if it fails, ignore and try the next module". So Touch ID is given first chance, and if you decline the dialog or no fingerprint is enrolled, sudo falls through to the password prompt that comes from the main `sudo` stack.
  - **`pam_tid.so`**: the Touch ID PAM module Apple ships in `/usr/lib/pam/pam_tid.so.2`. It pops the standard macOS Touch ID dialog and reports success/failure back to PAM. Requires a Mac with Touch ID hardware (M1+ MacBook, MagSafe-connected Touch ID keyboard on desktops, or Apple Watch on supported models).

#### Why `sufficient` and not `required` or `requisite`?

The four PAM control flags, briefly:

- **`required`**: must succeed; failure is recorded but the stack keeps going so an attacker can't probe which module failed
- **`requisite`**: must succeed; failure short-circuits the stack immediately
- **`sufficient`**: succeeds the whole stack on success; failure is ignored and falls through to the next module
- **`optional`**: result is ignored

We pick `sufficient` because we want Touch ID to be an alternative to password entry, not a precondition. If Touch ID isn't available (lid closed, no enrolled fingerprint, declined dialog, broken sensor), sudo silently moves on to the password path. No friction, no lockout.

#### Why not edit `/etc/pam.d/sudo` directly?

You can. `/etc/pam.d/sudo` is just a text file. But macOS updates replace it on every system upgrade, so your edit would silently disappear after the next macOS minor release. `sudo_local` is preserved across upgrades. That's its whole reason for existing.

#### Verifying it worked

```sh
# Reset the sudo timestamp so it can't cache a previous auth
sudo -k
# This sudo invocation should pop the Touch ID dialog
sudo -v
```

If you see the Touch ID dialog, you're good. If you see a password prompt instead, either:

- Touch ID isn't enrolled on this Mac: check System Settings → Touch ID & Password
- You're on a Mac without Touch ID hardware: use the password fallback - the hook handles this automatically
- The file path or content is wrong: re-run the `sudo tee` command and double-check

#### Undoing it

```sh
sudo rm /etc/pam.d/sudo_local
```

After this, sudo is back to its default (password only). The hook's auth flow will still work via the osascript password dialog path.

</details>

## 3. 8-hour freshness check

`gh-token-hygiene-guard` checks freshness before GitHub commands. It records activity in `~/.claude/gh-token-issued-at`.
After eight hours without tracked activity, the guard validates the active
token with GitHub. The Fnox wrapper performs the same validation before it
launches a child. The local activity stamp does not extend an expired token.
Scheduled Stop rotation excludes `gh`.

Refresh authentication with the package script:

```bash
pnpm gh login
```

This command refreshes an existing login through the vowen browser flow and
checks the required scopes. It reads the token with `gh auth token`. For
non-expiring tokens, it streams the value to Fnox's `set` command and verifies
the binding ID that `pnpm gh` uses. For expiring `ghu_*` tokens, it leaves the
credential in `gh`'s native store so `gh auth token` can refresh it on demand.
The token stays out of command arguments and environment variables. The native
`gh` credential stays in its configured storage, including `hosts.yml` when
`gh` uses that backend. Use `pnpm gh login` for sign-in recovery and routine
refresh. Do not run `gh auth refresh` directly.

8 hours is the workday boundary: one re-auth at session start, no in-flight interruption. Shorter cadences (1h, 4h) were considered and rejected. The Nx malware exfiltrated and exercised the token in 74 seconds, so any rotation cadence above "instantaneous" is the same qualitative defense. 8h minimizes friction while keeping the steal window bounded.

Local timestamp tracking is advisory. A malicious process can backdate the file. Real defense comes from the other layers in this doc, not the rotation cadence.

## What this doesn't defend against

- **Already-running malware with current token.** Fnox protects the copy used by vowen commands. A compromised process can still reach credentials exposed to its own process or read `gh`'s configured native store. Rotation matters for the next exfil; signed-commit enforcement, branch protection, and audit-log alerting limit the damage (see _Wave 2_ of the gh-token-hygiene-hook plan under `.claude/plans/`).
- **Phished OAuth flows.** A user typing credentials into a malicious login page bypasses every local defense. Phishing-resistant MFA (WebAuthn / passkeys) is the answer; the vowen doesn't enforce that here.
- **Compromised dependencies pulling tokens via gh subprocess.** A malicious npm package can `spawn('gh', ['auth', 'token'])` and exfiltrate. The defense is supply-chain review (Vowen scanning + minimumReleaseAge + checked deps).

## Recovery flow if a token leaks

1. **Revoke immediately** at <https://github.com/settings/tokens> (search "gh" or the token name, click Delete).
2. Audit recent activity: <https://github.com/settings/security-log>
3. Check repo audit logs for unauthorized pushes / workflow dispatches / PRs.
4. If anything looks wrong: rotate every repo's deploy keys, deploy tokens, and CI secrets accessible from the affected token's scope.
5. Re-issue the gh login through `pnpm gh login`, which preserves `gh`'s configured native storage; then grant only named scopes through the vowen scope flow.
6. File an incident note in the relevant repo's SECURITY log.

## Operational defaults

- `~/.claude/gh-token-issued-at`: local timestamp stamped by the hook when the user runs `gh auth login` or `gh auth refresh`. The 8h age check reads this.
- `~/.claude/gh-workflow-grant`: presence marker for an unconsumed workflow-dispatch authorization. Created when a bypass-authorized + auth-passed `gh auth refresh -s workflow` runs; deleted as soon as the first dispatch is let through.

## Refresh recovery - when the hook didn't see your refresh

The hook stamps `~/.claude/gh-token-issued-at` from a `PreToolUse` event - meaning it only sees `gh auth refresh` invocations that pass through Claude's tool layer. If you ran `gh auth refresh` in a side terminal (e.g. via the `<bash-input>` pasteback flow), the hook didn't see it and the stamp file stays at its prior age, so the next gh tool call gets the >8h block.

Three recovery paths, ordered from cleanest to most surgical:

1. **Run the refresh through Claude.** Ask Claude to run `gh auth refresh -h github.com` in a Bash tool call. The hook sees it, pre-stamps, and the next gh call goes through.
2. **Use the hook's `--stamp` CLI mode.** From any shell:

   ```sh
   node ~/.claude/hooks/vowen/gh-token-hygiene-guard/index.mts --stamp
   ```

   Writes a fresh `Date.now()` to the stamp file. Use this when you've already done `gh auth refresh` externally and don't want to re-run it.

3. **Auto-correction of malformed values.** If the stamp file contains a value less than `1577836800000` (2020-01-01 in ms), the hook treats it as malformed on the next read, re-stamps, and proceeds. For example, this happens if you accidentally wrote POSIX seconds via `date "+%s" > ~/.claude/gh-token-issued-at`. No manual intervention required; the malformed-value branch is there as a safety net for cases like the seconds-vs-ms confusion.

The stamp file is purely an in-process record of "when did the hook last see a refresh"; the actual token security lives in the OS keychain. A wrong stamp value can't escalate access - at worst it temporarily locks the user out of gh tool calls until they reauth or re-stamp.

No escape hatches. The hook is failsafe-deny on all invariants. The OS-auth path (Touch ID + osascript + dscl, called via absolute `/usr/bin/` paths to defeat PATH-hijack) is intentionally unreachable in unit tests; the auth path is exercised by manual smoke-testing when the hook ships.

## Heartbeat and recurring loops

Token freshness is tracked by a heartbeat stamp (`~/.claude/gh-token-issued-at`).
A recurring gh loop, PR scanning on a cron tick or CI watching, can outlive the
8-hour window even though it is actively and successfully using the token, and
the rotation then strands the loop mid-cycle. Active use is proof of liveness,
so every loop tick re-stamps the heartbeat FIRST:

```bash
node .vowen/scripts/gh-heartbeat.mts --quiet
```

The refresh is probe-gated: it runs `gh api user` and only stamps on a
successful authenticated response. A dead token is never stamped fresh - the
script exits 1 with the re-auth instruction instead, so the loop's failure mode
is a loud early exit rather than a masked expiry.

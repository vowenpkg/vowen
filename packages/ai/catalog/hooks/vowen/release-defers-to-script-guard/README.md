# release-defers-to-script-guard

**Type:** PreToolUse guard (Bash) - BLOCKS (exit 2). Vowen-scoped convention.

**Rule:** the release is code-is-law. In a vowen-managed repo the release +
publish pipeline scripts OWN every release step, so the agent must STOP
reasoning about releases and just run them. This guard blocks a HAND-ROLLED
release step run from Bash, because reaching for one means doing by hand what
the script already owns end to end.

## What it blocks

- `npm|pnpm|yarn version <arg>` - a manifest version mutation. A bare `npm
  version` with no argument only prints and passes.
- `npm|pnpm|yarn publish` - a registry publish.
- `npm pkg set version=<x>` - a manifest version write by another route.
- a package.json `"version"` edit via `sed`, `perl`, or `jq`, or a shell
  redirect that writes package.json a version value.
- `git tag <v-semver>` - creating a release tag, and `git push --tags` / `git
  push --follow-tags` / `git push <remote> <v-semver>` - pushing one.
- a direct `node .vowen/scripts/release/bump/run.mts` run - the bump is reached only THROUGH
  the pipeline, never called directly.
- `--tag` / `--dist-tag` on a pipeline script - the release CHANNEL. A
  `X.Y.Z-prerelease` manifest version is a release HINT the pipeline CONSUMES
  into a full release, not a prerelease to ship as-is. An agent that reads that
  version, concludes "prerelease, so publish under `next`", and passes a channel
  has decided what the script decides - and lands the release on the wrong
  dist-tag.

## What it allows

- `pnpm run release:github` and the fixed `publish:npm`, `npm:staged`, and
  `npm:approve` scripts with their own arguments. The scripts consume the version,
  prerelease hints included, so the agent must NOT reason about which version or
  channel to pass.
- read-only git - `status` / `log` / `diff` / `tag -l` / `show` - and every
  non-release command. Those match no rule.

<details>
<summary><b>How it decides</b>: the pure <code>decideReleaseGuard</code> function, AST command parsing, the CI and non-vowen stand-downs, the stable error code, the bypass phrase, and fail-open behavior</summary>

**Pure decision:** `decideReleaseGuard(command)` returns `{ blocked, reason }`.
It is exhaustively unit-tested without touching the filesystem. The wrapper adds
the CI passthrough, the vowen-membership scope stand-down, and the bypass
phrase.

**Parsing:** each git / npm / pnpm / yarn / node segment is AST-parsed via
`commandsFor`, robust to leading env assignments, `git -C <path>`, quoting, and
`&&` / `;` chains - so a quoted "npm publish" inside a message never
false-fires.

**Does NOT fire when:**

- the context is CI - `CI` / `GITHUB_ACTIONS` / `CONTINUOUS_INTEGRATION` set. CI
  runs the release through its own workflow, not an interactive agent.
- the acted-on repo is not vowen-managed - `scope: 'convention'` stands the hook
  down in a foreign repo.

**Stable code:** `ERR_VOWEN_RELEASE_DEFERS_TO_SCRIPT` in the block message.

**Bypass:** `Allow release-script bypass` typed verbatim in a recent user turn.

**Fails open** on parse / payload errors (exit 0) - a guard bug must not block
every Bash call.

</details>

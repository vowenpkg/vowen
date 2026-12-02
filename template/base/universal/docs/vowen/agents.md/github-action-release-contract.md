# The github-action release contract

A member on the `github-action` publish channel ships **the repository itself at
a git tag**. There is no registry upload: the runner checks out the tag and
executes the committed `dist/` bundle. That makes two things load-bearing that
no other channel has to think about - the committed bundle, and the tags that
point at it.

## The committed bundle is the artifact

- **`dist/` is what runs, `src/` is not.** A `dist/` that lags `src/` ships a
  bundle silently missing the change. The tag looks right, the code is old.
- **Only a rebuild proves currency.** Rebuild `dist/` from a clean checkout and
  diff it against the committed copy; a non-empty diff means the committed
  bundle is not what the sources produce. This is what GitHub does for its own
  actions - `actions/setup-node` and `actions/checkout` both run
  `actions/reusable-workflows/.github/workflows/check-dist.yml`, which does
  `npm ci --ignore-scripts`, `npm run build`, then fails when
  `git diff --ignore-space-at-eol <dist-path>` is non-empty, uploading the
  expected `dist/` as an artifact so the author can see what they should have
  committed.
- **Git ancestry is a pre-filter, never a proof.** Comparing "last commit
  touching `dist/`" against "last commit touching `src/`" can prove STALENESS,
  and cannot prove currency. One commit touching both passes the ancestry test
  whether or not anyone rebuilt; so does a hand-edited `dist/`, and so does a
  `dist/` built from a stale working tree. `committed-dist-is-current.mts` is
  that cheap pre-filter, and its passing verdict is named
  `no-staleness-proven` for exactly this reason - it is not a currency claim.

## Version tags are immutable

- **Every `v*` tag keeps its original commit.** This applies to full releases
  such as `v1.3.2` and line tags such as `v1` or `v1.3`.
- **A line tag identifies one full release on its line.** A `v1` tag can remain
  at `v1.3.0` after `v1.3.2` ships. It must point at a commit that also has a
  full `v1.*.*` release tag.
- **A release does not require a line tag.** A new `v2.0.0` release can ship
  without `v2`. Consumers use the full release tag or a commit SHA.
- **Invalid line tags need an explicit repair.** Publish a full release tag for
  the existing commit. Otherwise, remove the line tag with the required
  `vowen-tag-protection` exemption. Never move an existing `v*` tag.

## Enforcement

| Invariant                                               | Enforced by                                                     | Mode                                    |
| ------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------- |
| Committed `dist/` is byte-identical to a clean rebuild  | `.github/workflows/check-dist.yml`                              | blocking on every push and pull request |
| Committed `dist/` not provably stale against `src/`     | `.vowen/scripts/check/committed-dist-is-current.mts`            | blocking for GitHub Action members      |
| Each line tag points at a full release on the same line | `.vowen/scripts/check/github-action-aliases-are-not-frozen.mts` | blocking for GitHub Action members      |

The two checks gate on the roster: `publishesTo(roster, repoName,
'github-action')`. A repo on any other channel skips clean with a one-line
reason, never a silent no-op.

<details>
<summary><b>How check-dist.yml behaves</b> - why it triggers on <code>build.from</code> rather than <code>build.type</code>, why it compares with <code>git status --porcelain</code> instead of <code>git diff</code>, and why it wants a local rebuild step beside it</summary>

`check-dist.yml` is the authoritative gate and needs no such flag - it either
reproduces the committed bundle or it does not. It reaches only the members
that have one, delivered by the `isGithubAction` CONDITIONAL_FILES trigger,
which keys on `build.from` rather than `build.type`. The type is the wrong
axis: `type: js` also covers every member publishing to npm, and those ship a
tarball the registry builds from, with no committed bundle to rebuild.

It compares with `git status --porcelain -- dist` rather than `git diff`. A
rebuild emitting a NEW bundle file leaves it untracked, and `git diff` reports
nothing for an untracked path - a new entrypoint would ship absent from the tag
while the gate stayed green. Porcelain reports modified and untracked alike and
still ignores gitignored paths.

Pair it with a local rebuild step, the way `actions/setup-node` pairs
`check-dist.yml` with a `pre-checkin` script running format, lint, build, and
test together. When `dist/` is a tracked artifact, rebuilding it belongs in the
commit ritual; CI is the backstop for when someone skips it.

</details>

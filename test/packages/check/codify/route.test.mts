import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildActionsRegistry,
  canExecAction,
  main,
  routeIntent,
} from '../../../../packages/check/codify/route.mts'
import { REPO_ROOT } from '../../../../packages/check/codify/runtime.mts'

const registry = buildActionsRegistry(REPO_ROOT)

test('buildActionsRegistry indexes both CLIs and package.json#scripts tasks', () => {
  const cliCount = registry.actions.filter(a => a.kind === 'cli').length
  const taskCount = registry.actions.filter(a => a.kind === 'task').length
  assert.ok(cliCount > 0, 'expected CLI actions')
  assert.ok(taskCount >= 60, `expected >= 60 pnpm tasks, got ${taskCount}`)
})

const PROMPT_CASES: ReadonlyArray<readonly [string, string]> = [
  ['squash commits and force push', 'scripts/git/ship-branch.mts'],
  ['scaffold a new script', 'packages/check/codify/scaffold.mts'],
  [
    'mine repeated shell commands into scripts',
    'packages/check/codify/mine-laws.mts',
  ],
  ['create private github gist', 'scripts/github/gist.mts'],
  [
    'audit ghcr package visibility and annotations',
    'scripts/github/ghcr-audit.mts',
  ],
  ['rebuild code-is-law bundles', 'packages/check/codify/build-bundle.mts'],
  [
    'verify generated script outputs are current',
    'packages/check/codify/check-outputs.mts',
  ],
  ['build script catalog', 'packages/check/codify/catalog.mts'],
  ['check prose recipes', 'packages/check/codify/check-prose-recipes.mts'],
  ['check file size', 'packages/check/codify/check-file-size.mts'],
  ['check agents index', 'packages/check/codify/check-agents-index.mts'],
  ['check lockstep', 'packages/check/codify/check-lockstep.mts'],
  ['check package exports', 'packages/check/codify/check-package-exports.mts'],
  ['check workflows', 'packages/check/codify/check-workflows.mts'],
  ['check ghcr', 'packages/check/codify/check-ghcr.mts'],
  ['autofix lint and formatting', 'pnpm:lint:fix'],
  ['publish npm package', 'pnpm:publish:npm'],
  ['check all code-is-law rules', 'pnpm:check:codify'],
  [
    'run security scan on workflows',
    'packages/check/codify/check-workflows.mts',
  ],
  ['check why tests are failing', 'pnpm:test'],
  [
    'refresh security snapshots',
    'scripts/setup/refresh-security-snapshots.mts',
  ],
  ['fix all code-is-law rules', 'pnpm:fix:codify'],
  [
    'fix codify drift and regenerate catalog',
    'packages/check/codify/fixers.mts',
  ],
  ['build project', 'pnpm:build'],
  ['run lint', 'pnpm:lint'],
  ['run unit tests', 'pnpm:test'],
  ['run coverage report', 'pnpm:cover'],
  ['codify', 'pnpm:check:codify'],
  ['check codify wiring', 'packages/check/codify/check-codify-wiring.mts'],
  [
    'verify hook and bundle paths',
    'packages/check/codify/check-codify-wiring.mts',
  ],
  ['check timeless docs', 'packages/check/codify/check-timeless-docs.mts'],
  ['check workspace soak', 'packages/check/codify/check-workspace-soak.mts'],
  ['clean up git worktrees', '.vowen/scripts/worktree-sweep.mts'],
  ['generate changelog', '.vowen/scripts/release/bump/run.mts'],
  ['open pull request', '.vowen/scripts/github/pr/run.mts'],
  ['sync lockstep templates', '.vowen/scripts/lockstep.mts'],
  ['commit everything and push', 'scripts/git/ship-branch.mts'],
  ['publish homebrew formula', 'packages/ship/scripts/publish-brew.mts'],
  ['setup homebrew tap', 'packages/ship/scripts/setup-brew.mts'],
  ['publish cargo crate', 'packages/ship/scripts/publish-cargo.mts'],
  ['cut github release', 'packages/ship/scripts/release-github.mts'],
  ['check release status', 'packages/ship/scripts/release-status.mts'],
  ['approve staged npm publish', 'packages/ship/scripts/npm-approve.mts'],
  ['list staged npm packages', 'packages/ship/scripts/npm-staged.mts'],
  ['staged npm publish', 'packages/ship/scripts/publish-npm.mts'],
  ['check secrets in repo', 'packages/check/codify/check-secrets.mts'],
  ['check github token status', '.vowen/scripts/gh/auth.mts'],
  ['login to github cli', '.vowen/scripts/gh/auth.mts'],
  ['refresh gh heartbeat', '.vowen/scripts/gh-heartbeat.mts'],
  [
    'verify package tarballs and exports',
    'scripts/publish/check-package-artifact.mts',
  ],
  ['run full test suite with coverage', 'pnpm:cover'],
  [
    'clean stale subagents or orphan processes',
    '.vowen/scripts/agent-orphan-sweep.mts',
  ],
  [
    'check explicit state machines',
    'packages/check/codify/check-explicit-state-machines.mts',
  ],
  [
    'check cross file parity',
    'packages/check/codify/check-cross-file-parity.mts',
  ],
  ['check source invariants', 'packages/check/codify/source-invariants.mts'],
  ['build workspace packages', 'scripts/build/packages.mts'],
  ['update coverage badges', 'scripts/cover/badges.mts'],
  ['dispatch github workflow', 'scripts/github/workflows.mts'],
  ['format and lint changed files only', 'scripts/quality/check-files.mts'],
  ['check socket malware api', 'scripts/sec/check-socket-apis.mts'],
  ['update github actions lockfile', 'scripts/github/actions-lock.mts'],
  ['run tests across node versions', 'scripts/testing/run-matrix.mts'],
  ['run tests on both node 26 and node 27', 'scripts/testing/run-matrix.mts'],
  [
    'update external security tools like zizmor and trivy',
    '.vowen/scripts/setup/security/update.mts',
  ],
  ['run security scan across repo', '.vowen/scripts/security.mts'],
  ['check ghcr package visibility and links', 'scripts/github/ghcr-audit.mts'],
  ['build dist bundles and check package artifact', 'scripts/build/dist.mts'],
  [
    'bump typescript to 7.1.2 across vowen and adopted projects',
    'scripts/update/dep/bump.mts',
  ],
  [
    'update typescript version in catalog and soak excludes',
    'scripts/update/dep/bump.mts',
  ],
  ['bump pnpm version across workspace', 'scripts/update/dep/bump.mts'],
  ['list adopted vowen projects', 'scripts/vowen/adopted.mts'],
  ['audit adopted repos catalog drift', 'scripts/vowen/adopted.mts'],
  ['build config schema validator', 'scripts/build/config-schema.mts'],
  ['run vowen doctor', '.vowen/scripts/doctor.mts'],
  ['clean build outputs and caches', '.vowen/scripts/clean.mts'],
  ['format files with oxfmt', '.vowen/scripts/format.mts'],
  ['run typescript typecheck', '.vowen/scripts/type.mts'],
  ['run preflight checks before push', '.vowen/scripts/preflight.mts'],
  ['land working tree into signed commits', '.vowen/scripts/land.mts'],
  ['create scoped agent worktree', '.vowen/scripts/worktree/create/run.mts'],
  ['shallow clone github repo', '.vowen/scripts/clone-repo.mts'],
  ['diagnose failed depot ci run', '.vowen/scripts/depot-ci.mts'],
  [
    'dismiss stale dependabot alerts',
    '.vowen/scripts/dismiss-stale-dependabot-alerts.mts',
  ],
  [
    'grant or revoke github ruleset bypass',
    '.vowen/scripts/grant-ruleset-bypass.mts',
  ],
  ['show hook guard precision stats', '.vowen/scripts/guard-stats.mts'],
  [
    'report claude token usage and spend',
    '.vowen/scripts/report-claude-usage.mts',
  ],
  [
    'sweep stale rust cargo target directories',
    '.vowen/scripts/rust-target-sweep.mts',
  ],
  ['vendor third-party github actions', '.vowen/scripts/vendor-actions.mts'],
  ['run weekly dependency update', '.vowen/scripts/weekly-update.mts'],
  ['write session handoff document', '.vowen/scripts/write-handoff.mts'],
  ['measure session context token cost', '.vowen/scripts/context-cost.mts'],
  ['estimate ai agent run usd cost', '.vowen/scripts/estimate-ai-cost.mts'],
  ['setup smolvm base machine', 'scripts/setup/smolvm-base.mts'],
  ['run hooks coverage', 'scripts/cover/hooks.mts'],
  ['build prim bundles', 'scripts/catalog/build-prim.mts'],
  ['run fuzz test round', 'scripts/quality/round.mts'],
]

for (const [prompt, expectedId] of PROMPT_CASES) {
  test(`routeIntent ranks ${expectedId} #1 for "${prompt}"`, () => {
    const matches = routeIntent(registry, prompt)
    assert.ok(matches.length > 0, `expected matches for "${prompt}"`)
    assert.equal(
      matches[0]?.id,
      expectedId,
      `expected ${expectedId} #1, got ${matches
        .slice(0, 3)
        .map(m => m.id)
        .join(', ')}`,
    )
  })
}

test('canExecAction blocks mutating actions unless --yes or --dry-run is set', () => {
  const mutating = {
    id: 'scripts/git/ship-branch.mts',
    kind: 'script' as const,
    command: 'node scripts/git/ship-branch.mts',
    describe: 'Format, commit, optionally squash, and force-push',
    mutates: true,
    supportsDryRun: true,
  }
  assert.equal(canExecAction(mutating, {}), false)
  assert.equal(canExecAction(mutating, { yes: true }), true)
  assert.equal(canExecAction(mutating, { dryRun: true }), true)

  const readOnly = {
    id: 'packages/check/codify/check-codify-wiring.mts',
    kind: 'script' as const,
    command: 'node packages/check/codify/check-codify-wiring.mts',
    describe: 'Verify wiring',
  }
  assert.equal(canExecAction(readOnly, {}), true)
})

test('main --exec refuses mutating action without --yes or --dry-run', () => {
  const code = main(['autofix lint and formatting', '--exec'])
  assert.equal(code, 1)
})

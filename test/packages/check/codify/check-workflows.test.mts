import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkWorkflowText,
  checkWorkflows,
  runCheckWorkflowsCli,
} from '../../../../packages/check/codify/check-workflows.mts'
import { parseActionsLockPinnedRefs } from '../../../../packages/check/codify/workflows-actions-lock.mts'
import { withRepoFileIndex } from '../../../../packages/check/codify/shared.mts'

test('checkWorkflowText validates SHA pinning, top-level permissions, and pull_request_target checkout', () => {
  const clean = [
    'name: CI',
    'on: push',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  test:',
    '    steps:',
    '      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v4',
    '      - uses: ./.github/actions/local',
    '      - uses: docker://alpine:3.20',
  ].join('\n')
  assert.deepEqual(checkWorkflowText('.github/workflows/ci.yml', clean), [])

  const bad = [
    'name: Unsafe',
    'on: pull_request_target',
    'jobs:',
    '  test:',
    '    runs-on: self-hosted',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '        with:',
    '          ref: ${{ github.event.pull_request.head.sha }}',
    '      - run: curl http://insecure.example/a.tgz -o a.tgz',
  ].join('\n')
  assert.deepEqual(
    checkWorkflowText('.github/workflows/unsafe.yml', bad).map(v => v.rule),
    [
      'unpinned-action-ref',
      'workflow-plaintext-http-download',
      'missing-permissions-block',
      'unsafe-pull-request-target-checkout',
      'workflow-self-hosted-pr',
    ],
  )

  const injected = [
    'name: Injected',
    'on: issues',
    'permissions: write-all',
    'jobs:',
    '  triage:',
    '    steps:',
    '      - name: Safe via env',
    '        env:',
    '          TITLE: ${{ github.event.issue.title }}',
    '        run: echo "$TITLE"',
    '      - name: Inline injection',
    '        run: echo "${{ github.head_ref }}"',
    '      - name: Multiline injection',
    '        run: |',
    '          echo "Checking issue"',
    '          echo "${{ github.event.issue.body }}"',
    '      - name: Next step',
    '        run: echo ok',
    '      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567',
    '      - uses: docker://alpine:latest',
    '      - run: curl -fsSL https://example.com/x.sh | sh',
    '      - run: NODE_TLS_REJECT_UNAUTHORIZED=0 node a.mts',
    '      - run: echo aWQ= | base64 -d | bash',
    '      - run: ssh -o StrictHostKeyChecking=no user@host',
  ].join('\n')
  assert.deepEqual(
    checkWorkflowText('.github/workflows/injected.yml', injected).map(
      v => v.rule,
    ),
    [
      'broad-write-permissions',
      'unlabelled-action-sha',
      'unpinned-docker-image',
      'workflow-curl-pipe-shell',
      'workflow-tls-disabled',
      'workflow-obfuscated-pipe',
      'workflow-ssh-mitm',
      'workflow-template-injection',
      'workflow-template-injection',
    ],
  )
})

test('checkWorkflows scans .github/workflows and supports CLI execution', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflows-check-'))
  try {
    assert.equal(checkWorkflows(root).checkedWorkflows, 0)

    mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
    writeFileSync(
      path.join(root, '.github/workflows/ok.yml'),
      'permissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - uses: ./local\n',
    )
    assert.equal(checkWorkflows(root).ok, true)
    assert.equal(runCheckWorkflowsCli([], root), 0)
    assert.equal(runCheckWorkflowsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.github/workflows/bad.yaml'),
      'jobs:\n  a:\n    steps:\n      - uses: owner/action@main\n      - uses: owner/no-ref\n',
    )
    assert.equal(checkWorkflows(root).ok, false)
    assert.equal(runCheckWorkflowsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-workflows CLI executes via --describe', () => {
  const res = spawnSync(
    process.execPath,
    ['packages/check/codify/check-workflows.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /40-char SHAs/)
})

test('checkWorkflowText and checkWorkflows recognize actions.lock commit pins and reject unlocked or invalid pins', () => {
  const lockedYaml = [
    'name: Release',
    'on: push',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  build:',
    '    steps:',
    '      - uses: actions/checkout@v6.1.0',
    '      - uses: Actions/Setup-Node@v6.1.0',
    '      - uses: github/codeql-action/init@v3',
    '      - uses: owner/reusable/.github/workflows/ci.yml@v2',
  ].join('\n')

  // Without lockedActionKeys, all 4 symbolic refs fail as unpinned.
  assert.deepEqual(
    checkWorkflowText('.github/workflows/release.yml', lockedYaml).map(
      v => v.rule,
    ),
    [
      'unpinned-action-ref',
      'unpinned-action-ref',
      'unpinned-action-ref',
      'unpinned-action-ref',
    ],
  )

  // With lockedActionKeys covering all 4 canonical keys, workflow passes.
  assert.deepEqual(
    checkWorkflowText(
      '.github/workflows/release.yml',
      lockedYaml,
      new Set([
        'actions/checkout@v6.1.0',
        'actions/setup-node@v6.1.0',
        'github/codeql-action@v3',
        'owner/reusable@v2',
      ]),
    ),
    [],
  )

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflows-lock-'))
  try {
    mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
    writeFileSync(
      path.join(root, '.github/workflows/release.yml'),
      `${lockedYaml}\n`,
    )
    writeFileSync(
      path.join(root, '.github/workflows/other.yml'),
      [
        'permissions:',
        '  contents: read',
        'jobs:',
        '  check:',
        '    steps:',
        '      - uses: actions/checkout@v6.1.0',
        '      - uses: actions/upload-artifact@v5.0.0',
        '      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, '.github/workflows/actions.lock'),
      [
        "version: 'v0.0.3'",
        'workflows:',
        "    '.github/workflows/release.yml':",
        "        - 'actions/checkout@v6.1.0'",
        "        - 'actions/setup-node@v6.1.0'",
        "        - 'github/codeql-action@v3'",
        "        - 'owner/reusable@v2'",
        "    '.github/workflows/other.yml':",
        "        - 'actions/upload-artifact@v5.0.0'",
        'dependencies:',
        "    'actions/checkout@v6.1.0':",
        "        ref: 'v6.1.0'",
        "        commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
        '        owner_id: 44036562',
        '        repo_id: 197814629',
        "    'actions/setup-node@v6.1.0':",
        "        ref: 'v6.1.0'",
        "        commit: 'sha256-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'",
        '        uses:',
        "            - 'actions/checkout@v6.1.0'",
        "    'github/codeql-action@v3':",
        "        ref: 'v3'",
        "        commit: 'sha1-1111111111111111111111111111111111111111'",
        "    'owner/reusable@v2':",
        "        ref: 'v2'",
        "        commit: 'sha1-2222222222222222222222222222222222222222'",
        "    'actions/upload-artifact@v5.0.0':",
        "        ref: 'v5.0.0'",
        "        commit: 'sha1-not-a-valid-40-char-sha'",
      ].join('\n'),
    )

    const summary = checkWorkflows(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedWorkflows, 2)
    // release.yml has 0 violations; other.yml fails on checkout (not listed for other.yml),
    // upload-artifact (invalid commit digest), and unlabelled direct SHA.
    assert.deepEqual(
      summary.violations.map(v => `${v.file}:${v.line}:${v.rule}`),
      [
        '.github/workflows/other.yml:6:unpinned-action-ref',
        '.github/workflows/other.yml:7:unpinned-action-ref',
        '.github/workflows/other.yml:8:unlabelled-action-sha',
      ],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // Unsupported version fails closed.
  assert.equal(
    parseActionsLockPinnedRefs(
      [
        "version: 'v0.0.1'",
        'workflows:',
        "  '.github/workflows/ci.yml':",
        "    - 'actions/checkout@v4'",
        'dependencies:',
        "  'actions/checkout@v4':",
        "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
      ].join('\n'),
    ).size,
    0,
  )

  // Missing transitive dep or dependency cycle fails closed for that action.
  const brokenTransitive = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.2'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'owner/broken@v1'",
      "    - 'owner/cycle-a@v1'",
      "    - 'owner/ok@v1'",
      'dependencies:',
      "  'owner/broken@v1':",
      "    commit: 'sha1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'",
      '    uses:',
      "      - 'owner/missing@v1'",
      "  'owner/cycle-a@v1':",
      "    commit: 'sha1-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'",
      '    uses:',
      "      - 'owner/cycle-b@v1'",
      "  'owner/cycle-b@v1':",
      "    commit: 'sha1-cccccccccccccccccccccccccccccccccccccccc'",
      '    uses:',
      "      - 'owner/cycle-a@v1'",
      "  'owner/ok@v1':",
      "    commit: 'sha1-dddddddddddddddddddddddddddddddddddddddd'",
    ].join('\n'),
  )
  assert.deepEqual(
    [...(brokenTransitive.get('.github/workflows/ci.yml') ?? [])],
    ['owner/ok@v1'],
  )

  // Live repository workflows pass with .github/workflows/actions.lock.
  const live = checkWorkflows()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.ok(live.checkedWorkflows > 0)
})

test('parseActionsLockPinnedRefs enforces strict hostname, unique keys, indentation, and YAML 1.2 forms', () => {
  // Non-github.com hostname in v0.0.3 must fail closed.
  const evilHost = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    hostname: 'evil.example.com'",
      "    ref: 'v6.1.0'",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
    ].join('\n'),
  )
  assert.deepEqual([...(evilHost.get('.github/workflows/ci.yml') ?? [])], [])

  // Explicit github.com hostname in v0.0.3 is allowed, but forbidden in v0.0.2.
  const v3GithubHost = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    hostname: 'github.com'",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
    ].join('\n'),
  )
  assert.deepEqual(
    [...(v3GithubHost.get('.github/workflows/ci.yml') ?? [])],
    ['actions/checkout@v6.1.0'],
  )
  const v2Host = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.2'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    hostname: 'github.com'",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
    ].join('\n'),
  )
  assert.deepEqual([...(v2Host.get('.github/workflows/ci.yml') ?? [])], [])

  // Duplicate commit keys (valid then empty, or invalid then valid) fail closed.
  const dupCommitValidThenEmpty = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
      "    commit: ''",
    ].join('\n'),
  )
  assert.equal(dupCommitValidThenEmpty.size, 0)

  const dupCommitBadThenValid = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    commit: 'invalid'",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
    ].join('\n'),
  )
  assert.equal(dupCommitBadThenValid.size, 0)

  // Duplicate root sections fail closed.
  const dupRoot = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/a.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'workflows:',
      "  '.github/workflows/b.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
    ].join('\n'),
  )
  assert.equal(dupRoot.size, 0)

  // Malformed intermediate indentation fails closed instead of leaking into previous dependency.
  const badIndent = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "    'actions/checkout@v6.1.0':",
      "      commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
      "  'actions/other@v1':",
      "      commit: 'invalid'",
    ].join('\n'),
  )
  assert.equal(badIndent.size, 0)

  // Leading `---` and trailing `...` YAML document markers are supported.
  const docMarkers = parseActionsLockPinnedRefs(
    [
      '---',
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml':",
      "    - 'actions/checkout@v6.1.0'",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
      '...',
    ].join('\n'),
  )
  assert.deepEqual(
    [...(docMarkers.get('.github/workflows/ci.yml') ?? [])],
    ['actions/checkout@v6.1.0'],
  )

  // Flow sequences in workflows: and uses: (including trailing commas and comments) are supported.
  const flowSeqs = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      "  '.github/workflows/ci.yml': ['actions/setup-node@v6.1.0', ] # flow list",
      'dependencies:',
      "  'actions/checkout@v6.1.0':",
      "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
      '    uses: [] # none',
      "  'actions/setup-node@v6.1.0':",
      "    commit: 'sha1-395ad3262231945c25e8478fd5baf05154b1d79f'",
      "    uses: ['actions/checkout@v6.1.0', ] # trailing comma",
    ].join('\n'),
  )
  assert.deepEqual(
    [...(flowSeqs.get('.github/workflows/ci.yml') ?? [])],
    ['actions/setup-node@v6.1.0'],
  )

  // Unquoted mapping keys containing colons are parsed properly.
  const colonKey = parseActionsLockPinnedRefs(
    [
      "version: 'v0.0.3'",
      'workflows:',
      '  .github/workflows/ci.yml:',
      '    - owner/repo@tag:v1',
      'dependencies:',
      '  owner/repo@tag:v1:',
      '    commit: sha1-d23441a48e516b6c34aea4fa41551a30e30af803',
    ].join('\n'),
  )
  assert.deepEqual(
    [...(colonKey.get('.github/workflows/ci.yml') ?? [])],
    ['owner/repo@tag:v1'],
  )
})

test('checkWorkflows normalizes ./ workflowsRelDir prefix with and without RepoFileIndex', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflows-dotrel-'))
  try {
    mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
    writeFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      'permissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v6.1.0\n',
    )
    writeFileSync(
      path.join(root, '.github/workflows/actions.lock'),
      [
        "version: 'v0.0.3'",
        'workflows:',
        "  '.github/workflows/ci.yml':",
        "    - 'actions/checkout@v6.1.0'",
        'dependencies:',
        "  'actions/checkout@v6.1.0':",
        "    commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
      ].join('\n'),
    )
    const direct = checkWorkflows(root, './.github/workflows')
    assert.equal(direct.checkedWorkflows, 1)
    assert.equal(direct.ok, true, JSON.stringify(direct.violations))

    withRepoFileIndex(root, () => {
      const indexed = checkWorkflows(root, './.github/workflows')
      assert.equal(indexed.checkedWorkflows, 1)
      assert.equal(indexed.ok, true, JSON.stringify(indexed.violations))
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkWorkflows also scans packages/*/github/workflows/*.{yml,yaml}', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-wf-'))
  try {
    mkdirSync(path.join(root, 'packages/ship/github/workflows'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages/ship/github/workflows/bad.yml'),
      'permissions:\n  contents: read\njobs:\n  build:\n    steps:\n      - uses: owner/action@main\n',
    )
    const summary = checkWorkflows(root)
    assert.equal(summary.ok, false)
    assert.equal(summary.checkedWorkflows, 1)
    assert.equal(
      summary.violations[0]?.file,
      'packages/ship/github/workflows/bad.yml',
    )
    assert.equal(summary.violations[0]?.rule, 'unpinned-action-ref')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkWorkflowText flags secrets.* inside if: expressions while allowing env:-backed step outputs', () => {
  const safe = [
    'name: Safe Secret Gate',
    'on: workflow_dispatch',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  bot:',
    '    runs-on: ubuntu-24.04',
    '    steps:',
    '      - id: check',
    '        env:',
    '          TOKEN: ${{ secrets.BOT_TOKEN }}',
    '        run: |',
    '          # secrets.BOT_TOKEN in a shell comment is fine',
    '          test -n "$TOKEN" && echo "enabled=true" >> "$GITHUB_OUTPUT"',
    '      - if: steps.check.outputs.enabled == \'true\' # gated without secrets.BOT_TOKEN',
    '        run: echo ok',
  ].join('\n')
  assert.deepEqual(checkWorkflowText('.github/workflows/safe.yml', safe), [])

  const bad = [
    'name: Bad Secret Gate',
    'on: workflow_dispatch',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  bot:',
    '    if: secrets.ENABLE_BOT == \'true\'',
    '    runs-on: ubuntu-24.04',
    '    steps:',
    '      - if: (secrets.CLIENT_ID != \'\' || vars.CLIENT_ID != \'\')',
    '        run: echo one',
    '      - if: |',
    '          secrets[\'PRIVATE_KEY\'] != \'\'',
    '        run: echo two',
  ].join('\n')
  assert.deepEqual(
    checkWorkflowText('.github/workflows/bad.yml', bad).map(
      v => `${v.line}:${v.rule}`,
    ),
    [
      '7:workflow-secrets-in-if',
      '10:workflow-secrets-in-if',
      '13:workflow-secrets-in-if',
    ],
  )
})

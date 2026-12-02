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
} from '../../../../packages/check/code-is-law/check-workflows.mts'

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
    ['packages/check/code-is-law/check-workflows.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /40-char SHAs/)
})

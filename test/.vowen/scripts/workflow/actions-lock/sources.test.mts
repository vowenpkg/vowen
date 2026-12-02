import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  discoverWorkflowInputFiles,
  discoverWorkflowSources,
} from '../../../../../.vowen/scripts/workflow/actions-lock/sources.mts'

function setupRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sources-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(
  root: string,
  relativePath: string,
  content: string,
): void {
  const fullPath = path.join(root, relativePath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

test('discoverWorkflowSources discovers workflow steps, reusable workflows, and nested composite actions', t => {
  const root = setupRepo(t)

  writeRepoFile(
    root,
    '.github/workflows/ci.yml',
    [
      'on: push',
      'jobs:',
      '  reusable-local:',
      '    uses: ./.github/workflows/sub/reusable.yml',
      '  reusable-self:',
      '    uses: $/.github/workflows/reusable-yaml.yaml',
      '  reusable-self-again:',
      '    uses: $/.github/workflows/reusable-yaml.yaml',
      '  reusable-remote:',
      '    uses: org/repo/.github/workflows/release.yml@v1',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo hello',
      '      - uses: actions/checkout@v4',
      '      - uses: $/actions/outer',
      '      - uses: $/actions/outer',
      '      - uses: docker://alpine:3.20',
    ].join('\n'),
  )
  writeRepoFile(
    root,
    '.github/workflows/sub/reusable.yml',
    [
      'on: workflow_call',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/setup-node@v4',
    ].join('\n'),
  )
  writeRepoFile(
    root,
    '.github/workflows/reusable-yaml.yaml',
    [
      'on: workflow_call',
      'jobs:',
      '  lint:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/cache@v4',
    ].join('\n'),
  )
  writeRepoFile(
    root,
    'actions/outer/action.yml',
    [
      'name: Outer',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - run: echo step',
      '    - uses: $/actions/inner',
      '    - uses: actions/upload-artifact@v4',
    ].join('\n'),
  )
  writeRepoFile(
    root,
    'actions/inner/action.yaml',
    [
      'name: Inner',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: actions/download-artifact@v4',
    ].join('\n'),
  )

  const discovery = discoverWorkflowSources(root, '.github/workflows/ci.yml')
  assert.deepEqual(
    discovery.sources.map(source => ({
      workflowPath: source.workflowPath,
      sourcePath: source.sourcePath,
      role: source.role,
      raw: source.raw,
      kind: source.reference.kind,
    })),
    [
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'reusable-workflow',
        raw: './.github/workflows/sub/reusable.yml',
        kind: 'local-reusable-workflow',
      },
      {
        workflowPath: '.github/workflows/sub/reusable.yml',
        sourcePath: '.github/workflows/sub/reusable.yml',
        role: 'step',
        raw: 'actions/setup-node@v4',
        kind: 'external-action',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'reusable-workflow',
        raw: '$/.github/workflows/reusable-yaml.yaml',
        kind: 'same-repository',
      },
      {
        workflowPath: '.github/workflows/reusable-yaml.yaml',
        sourcePath: '.github/workflows/reusable-yaml.yaml',
        role: 'step',
        raw: 'actions/cache@v4',
        kind: 'external-action',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'reusable-workflow',
        raw: '$/.github/workflows/reusable-yaml.yaml',
        kind: 'same-repository',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'reusable-workflow',
        raw: 'org/repo/.github/workflows/release.yml@v1',
        kind: 'reusable-workflow',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'step',
        raw: 'actions/checkout@v4',
        kind: 'external-action',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'local-action',
        raw: '$/actions/outer',
        kind: 'same-repository',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: 'actions/outer/action.yml',
        role: 'composite-step',
        raw: '$/actions/inner',
        kind: 'same-repository',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: 'actions/inner/action.yaml',
        role: 'composite-step',
        raw: 'actions/download-artifact@v4',
        kind: 'external-action',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: 'actions/outer/action.yml',
        role: 'composite-step',
        raw: 'actions/upload-artifact@v4',
        kind: 'external-action',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'local-action',
        raw: '$/actions/outer',
        kind: 'same-repository',
      },
      {
        workflowPath: '.github/workflows/ci.yml',
        sourcePath: '.github/workflows/ci.yml',
        role: 'step',
        raw: 'docker://alpine:3.20',
        kind: 'docker',
      },
    ],
  )

  assert.deepEqual(
    discoverWorkflowInputFiles(root, '.github/workflows/ci.yml'),
    [
      '.github/workflows/ci.yml',
      '.github/workflows/reusable-yaml.yaml',
      '.github/workflows/sub/reusable.yml',
      'actions/inner/action.yaml',
      'actions/outer/action.yml',
    ],
  )
})

test('discoverWorkflowSources validates workflow and repository paths', t => {
  const root = setupRepo(t)

  for (const badPath of ['ci.yml', '.github/workflows/ci.txt']) {
    assert.throws(
      () => discoverWorkflowSources(root, badPath),
      /invalid workflow path/,
    )
  }

  for (const badPath of [
    '',
    '/.github/workflows/ci.yml',
    '.github/workflows/../workflows/ci.yml',
    '.github/workflows/./ci.yml',
    '.github/workflows/ci .yml',
    '.github/workflows/ci?x.yml',
  ]) {
    assert.throws(
      () => discoverWorkflowSources(root, badPath),
      /invalid repository path/,
    )
  }
})

test('discoverWorkflowSources rejects cycles in workflows and composite actions', t => {
  const root = setupRepo(t)

  writeRepoFile(
    root,
    '.github/workflows/a.yml',
    ['jobs:', '  call-b:', '    uses: ./.github/workflows/b.yml'].join('\n'),
  )
  writeRepoFile(
    root,
    '.github/workflows/b.yml',
    ['jobs:', '  call-a:', '    uses: ./.github/workflows/a.yml'].join('\n'),
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/a.yml'),
    /workflow source cycle includes \.github\/workflows\/a\.yml/,
  )

  writeRepoFile(
    root,
    '.github/workflows/comp.yml',
    [
      'jobs:',
      '  run:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: $/actions/a',
    ].join('\n'),
  )
  writeRepoFile(
    root,
    'actions/a/action.yml',
    'runs:\n  using: composite\n  steps:\n    - uses: $/actions/b\n',
  )
  writeRepoFile(
    root,
    'actions/b/action.yml',
    'runs:\n  using: composite\n  steps:\n    - uses: $/actions/a\n',
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/comp.yml'),
    /composite action cycle includes actions\/a/,
  )
})

test('discoverWorkflowSources rejects invalid references in jobs, steps, and composite actions', t => {
  const root = setupRepo(t)

  writeRepoFile(
    root,
    '.github/workflows/bad-job-ref.yml',
    ['jobs:', '  j:', '    uses: invalid-ref'].join('\n'),
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/bad-job-ref.yml'),
    /invalid workflow source "invalid-ref"/,
  )

  writeRepoFile(
    root,
    '.github/workflows/non-reusable-job.yml',
    ['jobs:', '  j:', '    uses: actions/checkout@v4'].join('\n'),
  )
  assert.throws(
    () =>
      discoverWorkflowSources(root, '.github/workflows/non-reusable-job.yml'),
    /job uses must name a reusable workflow: actions\/checkout@v4/,
  )

  writeRepoFile(
    root,
    '.github/workflows/bad-step-ref.yml',
    ['jobs:', '  j:', '    steps:', '      - uses: "actions/checkout"'].join(
      '\n',
    ),
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/bad-step-ref.yml'),
    /invalid workflow source "actions\/checkout"/,
  )

  writeRepoFile(
    root,
    '.github/workflows/bad-comp-step.yml',
    ['jobs:', '  j:', '    steps:', '      - uses: $/actions/bad'].join('\n'),
  )
  writeRepoFile(
    root,
    'actions/bad/action.yml',
    'runs:\n  using: composite\n  steps:\n    - uses: "$/"\n',
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/bad-comp-step.yml'),
    /invalid workflow source "\$\/"/,
  )
})

test('discoverWorkflowSources validates filesystem constraints, symlinks, file sizes, and missing local actions', t => {
  const root = setupRepo(t)
  const outsideDir = setupRepo(t)
  writeFileSync(path.join(outsideDir, 'outside.yml'), 'jobs: {}\n', 'utf8')
  mkdirSync(path.join(outsideDir, 'outside-action'), { recursive: true })
  writeFileSync(
    path.join(outsideDir, 'outside-action/action.yml'),
    'runs:\n  using: node20\n  main: index.js\n',
    'utf8',
  )

  mkdirSync(path.join(root, '.github/workflows/dir.yml'), { recursive: true })
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/dir.yml'),
    /workflow source is not a regular file/,
  )

  mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
  symlinkSync(
    path.join(outsideDir, 'outside.yml'),
    path.join(root, '.github/workflows/escape.yml'),
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/escape.yml'),
    /workflow source escapes repository root/,
  )

  writeRepoFile(
    root,
    '.github/workflows/big.yml',
    `# ${'a'.repeat(1024 * 1024 + 10)}\njobs: {}\n`,
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/big.yml'),
    /workflow source exceeds the 1048576-byte limit/,
  )

  writeFileSync(
    path.join(root, '.github/workflows/big-utf8.yml'),
    Buffer.alloc(1024 * 1024, 0xff),
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/big-utf8.yml'),
    /workflow source exceeds the 1048576-byte limit/,
  )

  writeRepoFile(
    root,
    '.github/workflows/missing-dir.yml',
    ['jobs:', '  j:', '    steps:', '      - uses: $/actions/missing'].join(
      '\n',
    ),
  )
  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/missing-dir.yml'),
    /local action directory does not exist: actions\/missing/,
  )

  mkdirSync(path.join(root, 'actions/empty'), { recursive: true })
  writeRepoFile(
    root,
    '.github/workflows/missing-manifest.yml',
    ['jobs:', '  j:', '    steps:', '      - uses: $/actions/empty'].join('\n'),
  )
  assert.throws(
    () =>
      discoverWorkflowSources(root, '.github/workflows/missing-manifest.yml'),
    /local action manifest is missing: actions\/empty\/action\.yml/,
  )

  mkdirSync(path.join(root, 'actions/escape-file'), { recursive: true })
  symlinkSync(
    path.join(outsideDir, 'outside-action/action.yml'),
    path.join(root, 'actions/escape-file/action.yml'),
  )
  writeRepoFile(
    root,
    '.github/workflows/escape-action-file.yml',
    ['jobs:', '  j:', '    steps:', '      - uses: $/actions/escape-file'].join(
      '\n',
    ),
  )
  assert.throws(
    () =>
      discoverWorkflowSources(root, '.github/workflows/escape-action-file.yml'),
    /workflow source escapes repository root/,
  )

  symlinkSync(
    path.join(outsideDir, 'outside-action'),
    path.join(root, 'actions/escape-dir'),
  )
  writeRepoFile(
    root,
    '.github/workflows/escape-action-dir.yml',
    ['jobs:', '  j:', '    steps:', '      - uses: $/actions/escape-dir'].join(
      '\n',
    ),
  )
  assert.throws(
    () =>
      discoverWorkflowSources(root, '.github/workflows/escape-action-dir.yml'),
    /workflow source escapes repository root/,
  )
})

test('discoverWorkflowSources enforces the 10000-node graph limit', t => {
  const root = setupRepo(t)
  const steps = Array.from({ length: 10_005 }, () => '      - run: echo ok')
  writeRepoFile(
    root,
    '.github/workflows/huge.yml',
    ['jobs:', '  j:', '    steps:', ...steps].join('\n'),
  )

  assert.throws(
    () => discoverWorkflowSources(root, '.github/workflows/huge.yml'),
    /workflow source graph exceeds the 10000-node limit/,
  )
})

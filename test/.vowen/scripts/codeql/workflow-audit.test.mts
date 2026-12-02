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
import { auditTriggeredWorkflows } from '../../../../.vowen/scripts/codeql/workflow-audit.mts'

function makeRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-workflow-audit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
  return dir
}

function writeWorkflow(root: string, relPath: string, content: string): void {
  const abs = path.join(root, '.github', 'workflows', relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

test('auditTriggeredWorkflows validates safe workflows and ignores non-matching triggers and non-yaml files', async t => {
  const repo = makeRepo(t)

  // Non-yaml file is skipped
  writeWorkflow(repo, 'README.md', '# ignored\n')

  // Nested safe workflow triggered by push to codeql-autofix-* and pull_request to default branch
  writeWorkflow(
    repo,
    'nested/safe-push.yml',
    `name: Safe Push
on:
  push:
    branches:
      - 'codeql-autofix-*'
      - '!codeql-autofix-99'
    branches-ignore:
      - 'other-*'
  pull_request:
    branches:
      - main
permissions: read-all
jobs:
  verify:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      metadata: none
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - run: echo ok
`,
  )

  // Workflow using none top-level permissions, array runs-on, custom checkout action, and branches with !exclude
  writeWorkflow(
    repo,
    'safe-pr.yaml',
    `name: Safe PR
on:
  pull_request:
    branches:
      - '*'
      - '!release/*'
permissions: none
jobs:
  check:
    runs-on:
      - ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
      - uses: ./.github/actions/vowen/checkout
        with:
          persist-credentials: false
      - name: Inline step without uses
        run: echo hello
`,
  )

  // Unrelated triggers (not push/pull_request/pull_request_target) are skipped
  writeWorkflow(
    repo,
    'schedule.yml',
    `name: Scheduled
on:
  schedule:
    - cron: '0 0 * * *'
  push:
    branches:
      - main
    branches-ignore:
      - 'codeql-autofix-1'
  pull_request:
    branches:
      - develop
jobs:
  nightly:
    runs-on: self-hosted
`,
  )

  // Scalar string `on` value is ignored (not array, not mapping)
  writeWorkflow(
    repo,
    'scalar-on.yml',
    `name: Scalar On
on: workflow_dispatch
jobs:
  run:
    runs-on: ubuntu-latest
`,
  )

  // Array `on` containing only unrelated event is skipped
  writeWorkflow(
    repo,
    'array-unrelated.yml',
    `name: Array Unrelated
on: [workflow_dispatch]
jobs:
  run:
    runs-on: ubuntu-latest
`,
  )

  const audit = await auditTriggeredWorkflows({
    repositoryRoot: repo,
    defaultBranch: 'main',
  })

  assert.equal(audit.schemaVersion, 1)
  assert.equal(audit.status, 'safe')
  assert.deepEqual(audit.problems, [])
  assert.equal(audit.workflows.length, 2)
  assert.deepEqual(
    audit.workflows.map(w => ({ path: w.path, events: w.events })),
    [
      {
        path: '.github/workflows/nested/safe-push.yml',
        events: ['push', 'pull_request'],
      },
      {
        path: '.github/workflows/safe-pr.yaml',
        events: ['pull_request'],
      },
    ],
  )
  assert.match(audit.digest, /^[a-f0-9]{64}$/u)
})

test('auditTriggeredWorkflows handles branch patterns, array triggers, and negative-only branch filters', async t => {
  const repo = makeRepo(t)

  // Array `on` with relevant event, empty branches array, negative-only branches, and wildcard prefixes
  writeWorkflow(
    repo,
    'array-on.yml',
    `name: Array Trigger
on:
  - push
  - pull_request
permissions:
  contents: read
jobs:
  one:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout
        with:
          persist-credentials: false
`,
  )

  // Non-record push/pull_request values (null and array) and negative-only branch patterns
  writeWorkflow(
    repo,
    'null-and-patterns.yml',
    `name: Patterns
on:
  push:
  pull_request:
    branches:
      - '!release/*'
permissions: read-all
jobs:
  a:
    runs-on: ubuntu-22.04
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
        with:
          persist-credentials: false
`,
  )

  // Double-star pattern and prefix* pattern
  writeWorkflow(
    repo,
    'glob-patterns.yml',
    `name: Glob Patterns
on:
  push:
    branches:
      - 'codeql-*'
  pull_request:
    branches:
      - '**'
permissions: read-all
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
`,
  )

  // Non-string branches entry and scalar branches entry both conservatively match
  writeWorkflow(
    repo,
    'unusual-branches.yml',
    `name: Unusual Branches
on:
  push:
    branches: main
  pull_request:
    branches:
      - 123
permissions: read-all
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
`,
  )

  // Empty branches array conservatively matches, and omitted branches (tags only) also matches
  writeWorkflow(
    repo,
    'empty-branches.yml',
    `name: Empty Branches
on:
  push:
    branches: []
  pull_request:
    paths:
      - 'src/**'
permissions: read-all
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
`,
  )

  // Null pull_request value conservatively matches
  writeWorkflow(
    repo,
    'null-pr.yml',
    `name: Null PR
on:
  pull_request:
permissions: read-all
jobs:
  a:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
`,
  )

  const audit = await auditTriggeredWorkflows({
    repositoryRoot: repo,
    defaultBranch: 'main',
  })
  assert.equal(audit.status, 'safe')
  assert.equal(audit.workflows.length, 6)
})

test('auditTriggeredWorkflows reports all blocked problem categories', async t => {
  const repo = makeRepo(t)

  // pull_request_target + secrets (dot and bracket) + write permissions + bad job permissions + self-hosted + persist-credentials
  writeWorkflow(
    repo,
    'blocked-all.yml',
    `name: Blocked All
on:
  pull_request_target:
    branches:
      - main
env:
  TOKEN_A: \${{ secrets.MY_TOKEN }}
  TOKEN_B: \${{ secrets['OTHER_TOKEN'] }}
  SAFE_NUM: 42
permissions:
  contents: write
jobs:
  build:
    runs-on:
      - ubuntu-latest
      - self-hosted
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
`,
  )

  // Unreadable `on` array (non-string entry), non-record jobs, missing runs-on, custom self-hosted label
  writeWorkflow(
    repo,
    'blocked-malformed.yml',
    `name: Blocked Malformed
on:
  - 42
jobs: invalid
`,
  )

  // Non-record job, invalid runs-on array/type, missing steps (each in its own workflow so every() doesn't short-circuit)
  writeWorkflow(
    repo,
    'blocked-job-shapes.yml',
    `name: Blocked Job Shapes
on:
  push:
permissions: read-all
jobs:
  bad_runner_type:
    runs-on: 123
    steps: []
`,
  )

  writeWorkflow(
    repo,
    'blocked-job-array-runner.yml',
    `name: Blocked Job Array Runner
on:
  push:
permissions: read-all
jobs:
  bad_runner_array:
    runs-on:
      - ubuntu-latest
      - 99
    steps: []
`,
  )

  writeWorkflow(
    repo,
    'blocked-job-not-map.yml',
    `name: Blocked Job Not Map
on:
  push:
permissions: read-all
jobs:
  not_a_map: true
  self_hosted_suffix:
    runs-on: custom-Self-Hosted
    steps: []
  non_ubuntu_runner:
    runs-on: macos-14
    steps: []
  missing_steps:
    runs-on: ubuntu-latest
`,
  )

  // Checkout without `with` (defaults to persist-credentials: true) and non-record step
  writeWorkflow(
    repo,
    'blocked-checkout.yml',
    `name: Blocked Checkout
on:
  push:
permissions: read-all
jobs:
  checkout_default:
    runs-on: ubuntu-latest
    steps:
      - 123
      - uses: actions/checkout@v4
`,
  )

  // Top-level permissions omitted and job permissions omitted -> unsafe permissions
  writeWorkflow(
    repo,
    'blocked-no-perms.yml',
    `name: Blocked No Perms
on:
  push:
    branches:
      - codeql-autofix-1
jobs:
  ok:
    runs-on: ubuntu-latest
    steps:
      - run: echo hi
`,
  )

  const audit = await auditTriggeredWorkflows({
    repositoryRoot: repo,
    defaultBranch: 'main',
  })

  assert.equal(audit.status, 'blocked')
  const problemText = audit.problems.join('\n')
  assert.match(problemText, /pull_request_target can run with privileged/)
  assert.match(problemText, /references repository or organization secrets/)
  assert.match(problemText, /no explicit read-only top-level permissions/)
  assert.match(problemText, /missing or write permissions/)
  assert.match(problemText, /unapproved or privileged runner/)
  assert.match(problemText, /persists a Git credential/)
})

test('auditTriggeredWorkflows rejects non-directory workflow root, symlinks, and non-mapping YAML', async t => {
  // 1. .github/workflows is a regular file
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-audit-file-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(path.join(dir, '.github'), { recursive: true })
    writeFileSync(path.join(dir, '.github', 'workflows'), 'not a dir', 'utf8')
    await assert.rejects(
      () =>
        auditTriggeredWorkflows({ repositoryRoot: dir, defaultBranch: 'main' }),
      /Workflow audit path is not a regular directory/,
    )
  }

  // 2. .github/workflows is a symlink
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-audit-symroot-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const target = path.join(dir, 'real-workflows')
    mkdirSync(target, { recursive: true })
    mkdirSync(path.join(dir, '.github'), { recursive: true })
    symlinkSync(target, path.join(dir, '.github', 'workflows'))
    await assert.rejects(
      () =>
        auditTriggeredWorkflows({ repositoryRoot: dir, defaultBranch: 'main' }),
      /Workflow audit path is not a regular directory/,
    )
  }

  // 3. Symlink inside .github/workflows
  {
    const repo = makeRepo(t)
    const outside = path.join(repo, 'outside.yml')
    writeFileSync(outside, 'name: outside\n', 'utf8')
    symlinkSync(outside, path.join(repo, '.github', 'workflows', 'link.yml'))
    await assert.rejects(
      () =>
        auditTriggeredWorkflows({
          repositoryRoot: repo,
          defaultBranch: 'main',
        }),
      /Workflow directory contains a symlink: link\.yml/,
    )
  }

  // 4. Non-mapping workflow YAML
  {
    const repo = makeRepo(t)
    writeWorkflow(repo, 'list.yml', '- item1\n- item2\n')
    await assert.rejects(
      () =>
        auditTriggeredWorkflows({
          repositoryRoot: repo,
          defaultBranch: 'main',
        }),
      /Workflow YAML is not a mapping: \.github\/workflows\/list\.yml/,
    )
  }
})

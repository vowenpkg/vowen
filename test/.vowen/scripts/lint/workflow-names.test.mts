import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  actionDisplayNameProblems,
  workflowDisplayNameProblems,
  workflowNameDiagnostics,
  workflowNameFiles,
} from '../../../../.vowen/scripts/lint/workflow-names.mts'

const SETUP_STEP = `      - name: Set up and install
        uses: ./.github/actions/vowen/setup-and-install`
const VALIDATE_STEP = `      - name: Validate publish task
        run: node .vowen/scripts/registry/npm/publish-dispatch-context.mts --name "$PUBLISH_TASK_NAME"
        env:
          PUBLISH_TASK_NAME: \${{ inputs.task-name }}`
const EXECUTE_STEP = `      - name: Run npm publish
        run: |
          echo "starting"
          node .vowen/scripts/npm/publish/run-cli.mts`

test('workflowDisplayNameProblems validates YAML, workflow names, run names, jobs, matrices, and parallel steps', () => {
  assert.deepEqual(workflowDisplayNameProblems('name: [unclosed'), [
    'cannot validate workflow name because YAML parsing failed',
  ])
  assert.deepEqual(workflowDisplayNameProblems('on: push\nname: 42\n'), [
    'requires a string workflow name',
  ])

  const badWorkflow = `name: Bad Name
run-name: Bad Run Name
jobs:
  broken: null
  matrix_job:
    name: Test \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest]
    steps: not-a-seq
  regular_job:
    name: Run checks
    steps:
      - just-a-scalar
      - parallel:
          - just-a-scalar
          - name: Valid parallel step
            run: echo ok
          - name: Bad Parallel Step
            run: echo nope
      - name: Bad Single Step
        run: echo nope
`
  const problems = workflowDisplayNameProblems(badWorkflow)
  assert.ok(
    problems.includes(
      'requires lowercase <type>: <description> form without emoji',
    ),
  )
  assert.ok(
    problems.includes(
      'run name requires a lowercase <type>: <description> label',
    ),
  )
  assert.ok(
    problems.includes(
      'job broken requires an explicit name starting with a capital letter',
    ),
  )
  assert.ok(
    problems.includes(
      'job matrix_job must display explicit matrix dimensions in parentheses',
    ),
  )
  assert.ok(
    problems.some(p =>
      p.includes(
        'job regular_job step 2 parallel step 1 requires an explicit name',
      ),
    ),
  )
  assert.ok(
    problems.some(p =>
      p.includes(
        'job regular_job step 2 parallel step 3 must use sentence case',
      ),
    ),
  )
  assert.ok(
    problems.some(p =>
      p.includes('job regular_job step 3 must use sentence case'),
    ),
  )

  const cleanWorkflow = `name: 'ci: checks'
run-name: 'ci: checks (\${{ github.ref_name }})'
jobs:
  check:
    name: Check (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest]
    steps:
      - name: Set up and install
        uses: ./.github/actions/vowen/setup-and-install
      - name: Run checks
        run: echo ok
`
  assert.deepEqual(workflowDisplayNameProblems(cleanWorkflow), [])
})

test('workflowDisplayNameProblems enforces npm publish task name contract variants', () => {
  const validSimple = `name: 'publish: npm'
run-name: 'publish: npm (\${{ inputs.task-name }})'
on:
  workflow_dispatch:
    inputs:
      task-name:
        type: string
        required: true
jobs:
  prep:
    name: Prepare metadata
    steps:
      - name: Echo
        run: echo hi
  publish:
    name: Publish package
    steps:
${SETUP_STEP}
${VALIDATE_STEP}
${EXECUTE_STEP}
`
  assert.deepEqual(workflowDisplayNameProblems(validSimple), [])

  const validCoordinated = `name: 'publish: npm'
run-name: 'publish: npm (\${{ inputs.coordinator-id || inputs.task-name }})'
on:
  workflow_dispatch:
    inputs:
      coordinator-id:
        type: string
        required: false
      task-name:
        type: string
        required: true
jobs:
  publish:
    name: Publish package
    steps:
${SETUP_STEP}
${VALIDATE_STEP}
${EXECUTE_STEP}
`
  assert.deepEqual(workflowDisplayNameProblems(validCoordinated), [])

  const invalidCases = [
    // Wrong run-name for publish: npm
    `name: 'publish: npm'
run-name: 'publish: wrong'
`,
    // Non-publish workflow name using npm publish run-name
    `name: 'chore: other'
run-name: 'publish: npm (\${{ inputs.task-name }})'
`,
    // Coordinated run-name missing coordinator-id input
    `name: 'publish: npm'
run-name: 'publish: npm (\${{ inputs.coordinator-id || inputs.task-name }})'
on:
  workflow_dispatch:
    inputs:
      task-name:
        type: string
        required: true
jobs:
  publish:
    name: Publish package
    steps:
${SETUP_STEP}
${VALIDATE_STEP}
${EXECUTE_STEP}
`,
    // jobs is not a map
    `name: 'publish: npm'
run-name: 'publish: npm (\${{ inputs.task-name }})'
on:
  workflow_dispatch:
    inputs:
      task-name:
        type: string
        required: true
jobs: invalid
`,
    // Validation has `if:` condition -> unguarded
    `name: 'publish: npm'
run-name: 'publish: npm (\${{ inputs.task-name }})'
on:
  workflow_dispatch:
    inputs:
      task-name:
        type: string
        required: true
jobs:
  publish:
    name: Publish package
    steps:
      - plain-scalar
${SETUP_STEP}
      - name: Validate publish task
        if: always()
        run: node .vowen/scripts/registry/npm/publish-dispatch-context.mts --name "$PUBLISH_TASK_NAME"
        env:
          PUBLISH_TASK_NAME: \${{ inputs.task-name }}
${EXECUTE_STEP}
`,
    // No job runs publish CLI (plus non-seq steps) -> publisherFound false
    `name: 'publish: npm'
run-name: 'publish: npm (\${{ inputs.task-name }})'
on:
  workflow_dispatch:
    inputs:
      task-name:
        type: string
        required: true
jobs:
  ignored: null
  nonseq:
    name: Non seq steps
    steps: not-a-seq
  publish:
    name: Publish package
    steps:
${SETUP_STEP}
${VALIDATE_STEP}
`,
  ]

  for (const source of invalidCases) {
    assert.ok(
      workflowDisplayNameProblems(source).includes(
        'run name must use the validated publish task name contract',
      ),
    )
  }
})

test('actionDisplayNameProblems validates YAML, name, and composite steps', () => {
  assert.deepEqual(actionDisplayNameProblems('name: [bad'), [
    'cannot validate action names because YAML parsing failed',
  ])
  assert.deepEqual(
    actionDisplayNameProblems(`name: bad action
runs:
  using: composite
  steps: not-a-list
`),
    [
      'action name requires an explicit name starting with a capital letter',
      'action requires a composite steps list',
    ],
  )
  assert.deepEqual(
    actionDisplayNameProblems(`name: Build bundle
runs:
  using: composite
  steps:
    - name: Bad Step Name
      run: echo hi
`),
    ['action step 1 must use sentence case; expected Bad step name'],
  )
  assert.deepEqual(
    actionDisplayNameProblems(`name: Run node helper
runs:
  using: node20
  main: index.js
`),
    [],
  )
})

test('workflowNameFiles discovers, normalizes, deduplicates, sorts, and filters files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflow-names-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
  mkdirSync(path.join(dir, '.github', 'actions', 'pack'), { recursive: true })
  mkdirSync(path.join(dir, 'template', 'sub', '.github', 'workflows'), {
    recursive: true,
  })
  mkdirSync(path.join(dir, 'template', 'sub', '.github', 'actions', 'lint'), {
    recursive: true,
  })

  writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), '')
  writeFileSync(path.join(dir, '.github', 'workflows', 'ci.lock.yml'), '')
  writeFileSync(path.join(dir, '.github', 'actions', 'pack', 'action.yml'), '')
  writeFileSync(
    path.join(dir, 'template', 'sub', '.github', 'workflows', 'test.yaml'),
    '',
  )
  writeFileSync(
    path.join(
      dir,
      'template',
      'sub',
      '.github',
      'actions',
      'lint',
      'action.yaml',
    ),
    '',
  )

  assert.deepEqual(workflowNameFiles({ cwd: dir }), [
    '.github/actions/pack/action.yml',
    '.github/workflows/ci.yml',
    'template/sub/.github/actions/lint/action.yaml',
    'template/sub/.github/workflows/test.yaml',
  ])

  const explicit = workflowNameFiles({
    cwd: dir,
    files: [
      path.join(dir, '.github', 'workflows', 'ci.yml'),
      '.github/workflows/ci.yml',
      'tmp/.github/workflows/ignored.yml',
      '.github/workflows/nested/ignored.yml',
      'README.md',
      '.github/actions/pack/action.yml',
    ],
  })
  assert.deepEqual(explicit, [
    '.github/actions/pack/action.yml',
    '.github/workflows/ci.yml',
  ])

  // Default options branch (uses REPO_ROOT) with empty explicit files
  assert.deepEqual(workflowNameFiles({ files: [] }), [])
  assert.deepEqual(workflowNameDiagnostics({ files: [] }), [])
})

test('workflowNameDiagnostics validates workflow filenames, ci.yml exception, and actions', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflow-diag-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
  mkdirSync(path.join(dir, '.github', 'actions', 'setup'), { recursive: true })

  // ci.yml exception: name starts with 'ci: '
  writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    `name: 'ci: main'
run-name: 'ci: main'
jobs:
  build:
    name: Build
    steps:
      - name: Run build
        run: echo ok
`,
  )
  // Mismatched filename
  writeFileSync(
    path.join(dir, '.github', 'workflows', 'wrong-file.yml'),
    `name: 'chore: sync'
run-name: 'chore: sync'
jobs:
  sync:
    name: Sync
    steps:
      - name: Run sync
        run: echo ok
`,
  )
  // Invalid name skips filename check
  writeFileSync(
    path.join(dir, '.github', 'workflows', 'bad-name.yml'),
    `name: Not canonical
run-name: 'chore: ok'
`,
  )
  // Action manifest with problem
  writeFileSync(
    path.join(dir, '.github', 'actions', 'setup', 'action.yml'),
    `name: bad action
runs:
  using: node20
  main: index.js
`,
  )

  const diagnostics = workflowNameDiagnostics({
    cwd: dir,
    files: [
      '.github/workflows/ci.yml',
      '.github/workflows/wrong-file.yml',
      '.github/workflows/bad-name.yml',
      '.github/actions/setup/action.yml',
    ],
  })

  assert.deepEqual(diagnostics, [
    '.github/actions/setup/action.yml: action name requires an explicit name starting with a capital letter. Fix the canonical label and sync its copies.',
    '.github/workflows/bad-name.yml: requires lowercase <type>: <description> form without emoji. Fix the canonical label and sync its copies.',
    '.github/workflows/wrong-file.yml: filename must be chore-sync.yml. Fix the canonical label and sync its copies.',
  ])
})

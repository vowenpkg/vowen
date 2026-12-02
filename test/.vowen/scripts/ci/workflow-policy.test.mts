import assert from 'node:assert/strict'
import test from 'node:test'

import { parseCiWorkflowPolicy } from '../../../../.vowen/scripts/ci/workflow-policy.mts'

test('parseCiWorkflowPolicy parses valid ci.yml with explicit and default job names, optional jobs, and conditional steps', () => {
  const yaml = `
name: 'ci: checks'
jobs:
  lint:
    name: Lint & Typecheck
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Conditional step
        if: always()
        run: echo skipped
      - name: Run lint
        run: pnpm lint
  test_fallback_id:
    steps:
      - name: Run tests
        run: pnpm test
  optional_if:
    if: github.event_name == 'push'
    steps:
      - name: Optional conditional only
        if: success()
        run: echo ok
  optional_continue:
    continue-on-error: true
    steps:
      - name: Advisory check
        run: echo warn
`
  const policy = parseCiWorkflowPolicy(yaml, 'ci.yml')
  assert.equal(policy.workflow, 'ci.yml')
  assert.equal(policy.jobs.length, 4)

  assert.equal(policy.jobs[0]?.name, 'Lint & Typecheck')
  assert.equal(policy.jobs[0]?.required, true)
  assert.deepEqual(policy.jobs[0]?.steps, ['Checkout', 'Run lint'])

  assert.equal(policy.jobs[1]?.name, 'test_fallback_id')
  assert.equal(policy.jobs[1]?.required, true)
  assert.deepEqual(policy.jobs[1]?.steps, ['Run tests'])

  assert.equal(policy.jobs[2]?.name, 'optional_if')
  assert.equal(policy.jobs[2]?.required, false)
  assert.deepEqual(policy.jobs[2]?.steps, [])

  assert.equal(policy.jobs[3]?.name, 'optional_continue')
  assert.equal(policy.jobs[3]?.required, false)
  assert.deepEqual(policy.jobs[3]?.steps, ['Advisory check'])
})

test('parseCiWorkflowPolicy expands matrix axes and matrix include entries', () => {
  const axesYaml = `
name: ci:matrix
jobs:
  build:
    name: Build \${{ matrix.os }} node-\${{ matrix.node }} fast-\${{ matrix.fast }}
    strategy:
      matrix:
        os: [ubuntu, macos]
        node: [20, 22]
        fast: [true]
    steps:
      - name: Test on \${{ matrix.os }}
        run: pnpm test
`
  const axesPolicy = parseCiWorkflowPolicy(axesYaml, 'ci.yml')
  assert.deepEqual(
    axesPolicy.jobs.map(job => ({
      name: job.name,
      required: job.required,
      steps: [...job.steps],
    })),
    [
      {
        name: 'Build ubuntu node-20 fast-true',
        required: true,
        steps: ['Test on ubuntu'],
      },
      {
        name: 'Build ubuntu node-22 fast-true',
        required: true,
        steps: ['Test on ubuntu'],
      },
      {
        name: 'Build macos node-20 fast-true',
        required: true,
        steps: ['Test on macos'],
      },
      {
        name: 'Build macos node-22 fast-true',
        required: true,
        steps: ['Test on macos'],
      },
    ],
  )

  const includeYaml = `
jobs:
  build:
    name: Build \${{ matrix.target }}
    strategy:
      matrix:
        include:
          - target: x64
            retries: 1
          - target: arm64
            enabled: false
    steps:
      - name: Compile \${{ matrix.target }}
        run: make
`
  const includePolicy = parseCiWorkflowPolicy(includeYaml, 'other.yml')
  assert.equal(includePolicy.workflow, 'other.yml')
  assert.deepEqual(
    includePolicy.jobs.map(job => job.name),
    ['Build x64', 'Build arm64'],
  )
})

test('parseCiWorkflowPolicy rejects invalid documents, workflow names, jobs, and steps', () => {
  assert.throws(
    () => parseCiWorkflowPolicy('- item', 'ci.yml'),
    /Unsupported CI workflow document\./,
  )
  assert.throws(
    () => parseCiWorkflowPolicy('name: build\njobs: {}', 'ci.yml'),
    /ci\.yml must declare a workflow name beginning with ci:\./,
  )
  assert.throws(
    () => parseCiWorkflowPolicy('name: 123\njobs: {}', 'ci.yml'),
    /ci\.yml must declare a workflow name beginning with ci:\./,
  )
  assert.throws(
    () => parseCiWorkflowPolicy('name: ci:ok\njobs: []', 'ci.yml'),
    /Unsupported CI workflow jobs\./,
  )
  assert.throws(
    () => parseCiWorkflowPolicy('name: ci:ok\njobs:\n  a: null', 'ci.yml'),
    /Unsupported CI workflow job a\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        'name: ci:ok\njobs:\n  a:\n    uses: org/repo/.github/workflows/w.yml@main',
        'ci.yml',
      ),
    /Unsupported reusable CI job a\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        'name: ci:ok\njobs:\n  a:\n    steps: []',
        'ci.yml',
      ),
    /CI job a has no steps\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        'name: ci:ok\njobs:\n  a:\n    steps:\n      - not-an-object',
        'ci.yml',
      ),
    /Unsupported CI workflow job a step 1\./,
  )
})

test('parseCiWorkflowPolicy rejects malformed or duplicate steps', () => {
  const base = 'name: ci:ok\njobs:\n  a:\n    steps:\n'

  // Missing name
  assert.throws(
    () => parseCiWorkflowPolicy(`${base}      - run: echo 1`, 'ci.yml'),
    /Unsupported executable step in CI job a\./,
  )
  // Blank name
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `${base}      - name: "  "\n        run: echo 1`,
        'ci.yml',
      ),
    /Unsupported executable step in CI job a\./,
  )
  // Both run and uses
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `${base}      - name: Bad\n        run: echo 1\n        uses: actions/checkout@v4`,
        'ci.yml',
      ),
    /Unsupported executable step in CI job a\./,
  )
  // Neither run nor uses (whitespace-only)
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `${base}      - name: Bad\n        run: "  "`,
        'ci.yml',
      ),
    /Unsupported executable step in CI job a\./,
  )
  // Required job with only conditional steps
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `${base}      - name: Cond\n        if: always()\n        run: echo 1`,
        'ci.yml',
      ),
    /CI job a has no mandatory executable steps\./,
  )
  // Duplicate executable step names
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `${base}      - name: Dup\n        run: echo 1\n      - name: Dup\n        run: echo 2`,
        'ci.yml',
      ),
    /CI job a has duplicate executable step names\./,
  )
})

test('parseCiWorkflowPolicy validates matrix strategies, includes, and expressions', () => {
  const wrapJob = (strategyBlock: string, jobName = 'j') => `
name: ci:ok
jobs:
  j:
    name: ${jobName}
${strategyBlock}
    steps:
      - name: Step
        run: echo 1
`
  // Non-object strategy / matrix
  assert.throws(
    () => parseCiWorkflowPolicy(wrapJob('    strategy: []'), 'ci.yml'),
    /Unsupported CI workflow strategy\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob('    strategy:\n      matrix: null'),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix\./,
  )
  // Bad axis: non-array, non-primitive, empty, or > MAX_JOBS
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob('    strategy:\n      matrix:\n        os: ubuntu'),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix axis os\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob('    strategy:\n      matrix:\n        os: [{}]'),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix axis os\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob('    strategy:\n      matrix:\n        os: []'),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix axis os\./,
  )
  const items257 = Array.from({ length: 257 }, (_, index) => index).join(', ')
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(`    strategy:\n      matrix:\n        n: [${items257}]`),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix axis n\./,
  )
  // Product exceeding 256
  const items17 = Array.from({ length: 17 }, (_, index) => index).join(', ')
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(
          `    strategy:\n      matrix:\n        a: [${items17}]\n        b: [${items17}]`,
        ),
        'ci.yml',
      ),
    /CI workflow matrix exceeds its expansion bound\./,
  )

  // Invalid include forms
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob('    strategy:\n      matrix:\n        include: {}'),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix include\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob('    strategy:\n      matrix:\n        include: []'),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix include\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(
          '    strategy:\n      matrix:\n        os: [linux]\n        include:\n          - os: macos',
        ),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix axes with include entries\./,
  )
  const include257 = Array.from(
    { length: 257 },
    (_, index) => `          - n: ${index}`,
  ).join('\n')
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(
          `    strategy:\n      matrix:\n        include:\n${include257}`,
        ),
        'ci.yml',
      ),
    /CI workflow matrix exceeds its expansion bound\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(
          '    strategy:\n      matrix:\n        include:\n          - bad',
        ),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix include entry\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(
          '    strategy:\n      matrix:\n        include:\n          - {}',
        ),
        'ci.yml',
      ),
    /Unsupported empty CI workflow matrix include entry\./,
  )
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        wrapJob(
          '    strategy:\n      matrix:\n        include:\n          - os: [linux]',
        ),
        'ci.yml',
      ),
    /Unsupported CI workflow matrix value\./,
  )

  // Expression errors
  assert.throws(
    () =>
      parseCiWorkflowPolicy(wrapJob('', '"${{ matrix.missing }}"'), 'ci.yml'),
    /Unsupported CI workflow expression matrix\.missing\./,
  )
  assert.throws(
    () => parseCiWorkflowPolicy(wrapJob('', '"${{ github.ref }}"'), 'ci.yml'),
    /Unsupported CI workflow expression\./,
  )
})

test('parseCiWorkflowPolicy validates aggregate job collection constraints', () => {
  // Empty jobs
  assert.throws(
    () => parseCiWorkflowPolicy('name: ci:ok\njobs: {}', 'ci.yml'),
    /CI workflow has empty, duplicate, or excessive jobs\./,
  )
  // No required jobs
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `
name: ci:ok
jobs:
  opt:
    continue-on-error: true
    steps:
      - name: Run
        run: echo 1
`,
        'ci.yml',
      ),
    /CI workflow has empty, duplicate, or excessive jobs\./,
  )
  // Duplicate expanded job names
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `
name: ci:ok
jobs:
  one:
    name: Shared
    steps:
      - name: Run
        run: echo 1
  two:
    name: Shared
    steps:
      - name: Run
        run: echo 2
`,
        'ci.yml',
      ),
    /CI workflow has empty, duplicate, or excessive jobs\./,
  )
  // Total jobs > 256 across multiple jobs
  const items150 = Array.from({ length: 150 }, (_, index) => index).join(', ')
  assert.throws(
    () =>
      parseCiWorkflowPolicy(
        `
name: ci:ok
jobs:
  one:
    name: One \${{ matrix.i }}
    strategy:
      matrix:
        i: [${items150}]
    steps:
      - name: Run
        run: echo 1
  two:
    name: Two \${{ matrix.i }}
    strategy:
      matrix:
        i: [${items150}]
    steps:
      - name: Run
        run: echo 2
`,
        'ci.yml',
      ),
    /CI workflow has empty, duplicate, or excessive jobs\./,
  )
})

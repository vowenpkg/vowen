import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyReleaseCiJobs,
  requiredReleaseCiJobs,
  selectReleaseCiRun,
} from '../../../../../.vowen/scripts/release/pipeline/ci-binding.mts'

test('selectReleaseCiRun selects the newest matching push ci: gates run', () => {
  const sha = 'a'.repeat(40)
  const selected = selectReleaseCiRun(
    [
      {
        attempt: 1,
        databaseId: 100,
        event: 'pull_request',
        headSha: sha,
        status: 'completed',
        workflowName: 'ci: gates',
      },
      {
        attempt: 1,
        databaseId: 101,
        event: 'push',
        headSha: 'b'.repeat(40),
        status: 'completed',
        workflowName: 'ci: gates',
      },
      {
        attempt: 1,
        databaseId: 102,
        event: 'push',
        headSha: sha,
        status: 'completed',
        workflowName: 'other',
      },
      {
        attempt: 1,
        databaseId: 0,
        event: 'push',
        headSha: sha,
        status: 'completed',
        workflowName: 'ci: gates',
      },
      {
        attempt: 1,
        databaseId: 1.5,
        event: 'push',
        headSha: sha,
        status: 'completed',
        workflowName: 'ci: gates',
      },
      {
        attempt: 1,
        databaseId: 200,
        event: 'push',
        headSha: sha,
        status: 'completed',
        workflowName: 'ci: gates',
      },
      {
        attempt: 2,
        databaseId: 250,
        event: 'push',
        headSha: sha,
        status: 'in_progress',
        workflowName: 'ci: gates',
      },
    ],
    sha,
  )

  assert.equal(selected?.databaseId, 250)
  assert.equal(selectReleaseCiRun([], sha), undefined)
})

test('requiredReleaseCiJobs extracts check, matrix test, and validate job names', () => {
  const fullWorkflow = `
jobs:
  check:
    name: Check
  test:
    name: Test (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest]
  validate:
    name: Validate
`
  assert.deepEqual(requiredReleaseCiJobs(fullWorkflow), [
    'Check',
    'Test (ubuntu-latest)',
    'Test (macos-latest)',
    'Validate',
  ])

  const checkAndValidateOnly = `
jobs:
  check:
    name: Check
  validate:
    name: Validate
`
  assert.deepEqual(requiredReleaseCiJobs(checkAndValidateOnly), [
    'Check',
    'Validate',
  ])

  const checkAndTestOnly = `
jobs:
  check:
    name: Check
  test:
    name: Test (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest]
`
  assert.deepEqual(requiredReleaseCiJobs(checkAndTestOnly), [
    'Check',
    'Test (ubuntu-latest)',
  ])
})

test('requiredReleaseCiJobs rejects malformed workflows and unsupported test matrices', () => {
  assert.throws(
    () => requiredReleaseCiJobs('null'),
    /Trusted CI workflow has no jobs/,
  )
  assert.throws(
    () => requiredReleaseCiJobs('name: ci\njobs: []\n'),
    /Trusted CI workflow has no jobs/,
  )
  assert.throws(
    () => requiredReleaseCiJobs('jobs:\n  build:\n    name: Build\n'),
    /Trusted CI workflow lacks correctness jobs/,
  )
  assert.throws(
    () => requiredReleaseCiJobs('jobs:\n  check:\n    name: Check\n'),
    /Trusted CI workflow lacks correctness jobs/,
  )
  assert.throws(
    () =>
      requiredReleaseCiJobs(`
jobs:
  check:
    name: 123
  validate:
    name: Validate
`),
    /Trusted CI job has no name/,
  )
  assert.throws(
    () =>
      requiredReleaseCiJobs(`
jobs:
  check:
    name: Check
  test:
    name: Test (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest]
  validate: null
`),
    /Trusted CI job has no name/,
  )
  assert.throws(
    () =>
      requiredReleaseCiJobs(`
jobs:
  check:
    name: Check
  test:
    name: Test
`),
    /Trusted test matrix is unsupported/,
  )
  assert.throws(
    () =>
      requiredReleaseCiJobs(`
jobs:
  check:
    name: Check
  test:
    name: Test (\${{ matrix.os }})
    strategy:
      matrix:
        os: []
`),
    /Trusted test matrix is unsupported/,
  )
  assert.throws(
    () =>
      requiredReleaseCiJobs(`
jobs:
  check:
    name: Check
  test:
    name: Test (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest, 42]
`),
    /Trusted test matrix is unsupported/,
  )
  assert.throws(
    () =>
      requiredReleaseCiJobs(`
jobs:
  check:
    name: Check
  test:
    name: Test static
    strategy:
      matrix:
        os: [ubuntu-latest]
`),
    /Trusted test matrix is unsupported/,
  )
})

test('classifyReleaseCiJobs distinguishes green, pending, and red verdicts', () => {
  assert.equal(classifyReleaseCiJobs([], []), 'red')

  assert.equal(
    classifyReleaseCiJobs(
      [{ conclusion: 'success', name: 'Check', status: 'completed' }],
      ['Check', 'Validate'],
    ),
    'red',
  )

  assert.equal(
    classifyReleaseCiJobs(
      [
        { conclusion: 'success', name: 'Check', status: 'completed' },
        { conclusion: 'success', name: 'Check', status: 'completed' },
      ],
      ['Check'],
    ),
    'red',
  )

  assert.equal(
    classifyReleaseCiJobs(
      [
        { conclusion: 'success', name: 'Check', status: 'completed' },
        { conclusion: null, name: 'Validate', status: 'in_progress' },
      ],
      ['Check', 'Validate'],
    ),
    'pending',
  )

  assert.equal(
    classifyReleaseCiJobs(
      [
        { conclusion: 'success', name: 'Check', status: 'completed' },
        { conclusion: 'failure', name: 'Validate', status: 'completed' },
      ],
      ['Check', 'Validate'],
    ),
    'red',
  )

  assert.equal(
    classifyReleaseCiJobs(
      [
        { conclusion: 'success', name: 'Check', status: 'completed' },
        { conclusion: 'success', name: 'Validate', status: 'completed' },
        { conclusion: 'failure', name: 'Unrelated', status: 'completed' },
      ],
      ['Check', 'Validate'],
    ),
    'green',
  )
})

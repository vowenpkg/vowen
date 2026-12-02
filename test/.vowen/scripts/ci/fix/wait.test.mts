import assert from 'node:assert/strict'
import test from 'node:test'

import {
  readPassingExactCiRun,
  validateCiWorkflowJobs,
  waitForExactCiRun,
  type CiRun,
  type CiRunDeps,
  type CiRunProgress,
} from '../../../../../.vowen/scripts/ci/fix/wait.mts'
import type { CiWorkflowPolicy } from '../../../../../.vowen/scripts/ci/workflow-policy.mts'
import { RUNNER_IMAGE_POLICY } from '../../../../../.vowen/scripts/github/runner-images.mts'

const SHA = 'a'.repeat(40)
const BRANCH = 'main'
const REPO = 'octo/vowen'

function makeClock(start = 1000) {
  let time = start
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms
    },
  }
}

function makeDeps(overrides: Partial<CiRunDeps> = {}): CiRunDeps {
  return {
    listCiRuns: async () => [],
    readCiRun: async () => ({}),
    listCiJobs: async () => [],
    sleep: async () => {},
    ...overrides,
  }
}

function makeMatrixJobs(options: { failMacRunTests?: boolean } = {}) {
  const linux = RUNNER_IMAGE_POLICY.roles['linux-x64']!.label
  const mac = RUNNER_IMAGE_POLICY.roles['macos-arm64']!.aliases[0]!
  const win = RUNNER_IMAGE_POLICY.roles['windows-x64']!.label
  return [
    {
      name: 'Check',
      conclusion: 'success',
      steps: [{ name: 'Check', conclusion: 'success' }],
    },
    {
      name: `Test (${linux})`,
      conclusion: 'success',
      steps: [{ name: 'Run tests', conclusion: 'success' }],
    },
    {
      name: `Test (${mac})`,
      conclusion: 'success',
      steps: [
        {
          name: 'Run tests',
          conclusion: options.failMacRunTests ? 'failure' : 'success',
        },
      ],
    },
    {
      name: `Test (${win})`,
      conclusion: 'success',
      steps: [{ name: 'Run tests', conclusion: 'success' }],
    },
  ]
}

test('waitForExactCiRun validates timeoutMs', async () => {
  for (const timeoutMs of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () =>
        waitForExactCiRun({
          branch: BRANCH,
          repo: REPO,
          sha: SHA,
          timeoutMs,
          deps: makeDeps(),
        }),
      /CI timeout is invalid/,
    )
  }
})

test('waitForExactCiRun discovers after retries, emits progress, and polls until completion', async () => {
  const clock = makeClock(0)
  const progress: CiRunProgress[] = []
  const selectedIds: number[] = []
  let listCalls = 0
  let readCalls = 0

  const deps = makeDeps({
    now: clock.now,
    sleep: async ms => {
      clock.advance(ms)
    },
    listCiRuns: async query => {
      listCalls += 1
      assert.equal(query.workflow, undefined)
      assert.equal(query.token, 'tok')
      if (listCalls < 7) {
        return [
          // Non-matching candidate filters
          { headSha: 'b'.repeat(40), databaseId: 10 },
          { headSha: SHA, databaseId: 11, event: 'pull_request' },
          { headSha: SHA, databaseId: 12, event: 'push' },
        ]
      }
      return [{ headSha: SHA, databaseId: 42, event: 'push' }]
    },
    readCiRun: async () => {
      readCalls += 1
      return {
        databaseId: 42,
        headSha: SHA,
        event: 'push',
        status: readCalls === 1 ? 'in_progress' : 'completed',
        conclusion: readCalls === 1 ? null : 'success',
      }
    },
    listCiJobs: async () => [
      {
        name: 'Check',
        conclusion: 'success',
        steps: [
          { name: 'Check', conclusion: 'success' },
          { name: 'Test affected changes', conclusion: 'success' },
        ],
      },
    ],
  })

  const runId = await waitForExactCiRun({
    branch: BRANCH,
    repo: REPO,
    sha: SHA,
    runId: 42,
    expectedEvent: 'push',
    monitorToken: 'tok',
    deps,
    onRunSelected: id => selectedIds.push(id),
    onProgress: p => progress.push(p),
  })

  assert.equal(runId, 42)
  assert.deepEqual(selectedIds, [42])
  assert.deepEqual(progress, [
    { phase: 'start', branch: BRANCH, sha: SHA },
    { phase: 'discover', attempt: 6, attempts: 24, sha: SHA },
    { phase: 'run', runId: 42, status: 'unknown' },
    { phase: 'run', runId: 42, status: 'in_progress' },
    { phase: 'run', runId: 42, status: 'completed' },
  ])
})

test('waitForExactCiRun fails when discovery exhausts attempts', async () => {
  const clock = makeClock(0)
  const sleepCalls: number[] = []
  await assert.rejects(
    () =>
      waitForExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        attempts: 2,
        timeoutMs: 60_000,
        deps: makeDeps({
          now: clock.now,
          sleep: async ms => {
            sleepCalls.push(ms)
            clock.advance(ms)
          },
        }),
      }),
    /CI delivery failed\. Where: exact-run lookup/,
  )
  assert.deepEqual(sleepCalls, [5000])
})

test('waitForExactCiRun uses default Date.now and rejects invalid run ID', async () => {
  await assert.rejects(
    () =>
      waitForExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        attempts: 1,
        deps: makeDeps({
          listCiRuns: async () => [{ headSha: SHA, databaseId: 0 }],
        }),
      }),
    /invalid run ID/,
  )
})

test('waitForExactCiRun rejects selected run identity changes during polling', async () => {
  const clock = makeClock(0)
  const policy: CiWorkflowPolicy = {
    workflow: 'ci.yml',
    jobs: [{ name: 'Check', required: true, steps: ['Run'] }],
  }
  const initial: CiRun = {
    databaseId: 99,
    headSha: SHA,
    workflowPath: '.github/workflows/ci.yml',
    branch: BRANCH,
    repository: REPO,
    event: 'push',
    status: 'queued',
  }

  const mutations: Array<Partial<CiRun>> = [
    { databaseId: 100 },
    { headSha: 'b'.repeat(40) },
    { workflowPath: '.github/workflows/other.yml' },
    { branch: 'other' },
    { repository: 'other/repo' },
    { event: 'pull_request' },
  ]

  for (const mutation of mutations) {
    let reads = 0
    await assert.rejects(
      () =>
        waitForExactCiRun({
          branch: BRANCH,
          repo: REPO,
          sha: SHA,
          expectedEvent: 'push',
          policy,
          timeoutMs: 100_000,
          deps: makeDeps({
            now: clock.now,
            sleep: async ms => clock.advance(ms),
            listCiRuns: async query => {
              assert.equal(query.workflow, 'ci.yml')
              return [initial]
            },
            readCiRun: async () => {
              reads += 1
              return reads === 1 ? { ...initial, ...mutation } : initial
            },
          }),
        }),
      /Saw: changed identity/,
    )
  }
})

test('waitForExactCiRun stops when deadline elapses during polling', async () => {
  const clock = makeClock(0)
  await assert.rejects(
    () =>
      waitForExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        timeoutMs: 1000,
        deps: makeDeps({
          now: clock.now,
          sleep: async ms => clock.advance(ms),
          listCiRuns: async () => [
            { databaseId: 7, headSha: SHA, status: 'in_progress' },
          ],
        }),
      }),
    /CI monitoring stopped\. Where: run 7\. Saw: elapsed deadline/,
  )

  // Also cover loop exit when deadline is exceeded before readCiRun returns
  const clock2 = makeClock(0)
  await assert.rejects(
    () =>
      waitForExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        timeoutMs: 50_000,
        deps: makeDeps({
          now: clock2.now,
          sleep: async () => clock2.advance(50_000),
          listCiRuns: async () => [
            { databaseId: 8, headSha: SHA, status: 'in_progress' },
          ],
        }),
      }),
    /CI monitoring stopped\. Where: run 8\. Saw: elapsed deadline/,
  )
})

test('waitForExactCiRun supports requiredPolicy early polling while required jobs are pending', async () => {
  const clock = makeClock(0)
  const policy: CiWorkflowPolicy = {
    workflow: 'ci.yml',
    jobs: [
      { name: 'Lint', required: true, steps: ['Run lint'] },
      { name: 'Optional', required: false, steps: [] },
    ],
  }
  let jobReadCount = 0

  const runId = await waitForExactCiRun({
    branch: BRANCH,
    repo: REPO,
    sha: SHA,
    policy,
    timeoutMs: 60_000,
    deps: makeDeps({
      now: clock.now,
      sleep: async ms => clock.advance(ms),
      listCiRuns: async () => [
        {
          databaseId: 55,
          headSha: SHA,
          workflowPath: '.github/workflows/ci.yml',
          branch: BRANCH,
          repository: REPO,
          status: 'in_progress',
        },
      ],
      readCiRun: async () => ({
        databaseId: 55,
        headSha: SHA,
        workflowPath: '.github/workflows/ci.yml',
        branch: BRANCH,
        repository: REPO,
        status: 'in_progress',
      }),
      listCiJobs: async () => {
        jobReadCount += 1
        if (jobReadCount === 1) {
          return [{ name: 'Lint', conclusion: null }]
        }
        return [
          {
            name: 'Lint',
            conclusion: 'success',
            steps: [{ name: 'Run lint', conclusion: 'success' }],
          },
          { name: 'Optional', conclusion: 'skipped' },
        ]
      },
    }),
  })
  assert.equal(runId, 55)
})

test('waitForExactCiRun rejects malformed or duplicate jobs under requiredPolicy', async () => {
  const policy: CiWorkflowPolicy = {
    workflow: 'ci.yml',
    jobs: [{ name: 'Lint', required: true, steps: ['Run lint'] }],
  }
  const run: CiRun = {
    databaseId: 66,
    headSha: SHA,
    workflowPath: '.github/workflows/ci.yml',
    branch: BRANCH,
    repository: REPO,
    status: 'in_progress',
  }

  await assert.rejects(
    () =>
      waitForExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        policy,
        deps: makeDeps({
          listCiRuns: async () => [run],
          listCiJobs: async () => ['bad-job'],
        }),
      }),
    /Saw: malformed job list/,
  )

  await assert.rejects(
    () =>
      waitForExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        policy,
        deps: makeDeps({
          listCiRuns: async () => [run],
          listCiJobs: async () => [
            { name: 'Lint', conclusion: 'success' },
            { name: 'Lint', conclusion: 'success' },
          ],
        }),
      }),
    /Saw: duplicate job Lint/,
  )
})

test('readPassingExactCiRun validates run, generic ci-gates policy, and non-Check runs', async () => {
  // Missing run
  await assert.rejects(
    () =>
      readPassingExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        deps: makeDeps(),
      }),
    /CI evidence is no longer passing/,
  )

  // Non-success conclusion (both defined and undefined)
  for (const conclusion of ['failure', undefined]) {
    await assert.rejects(
      () =>
        readPassingExactCiRun({
          branch: BRANCH,
          repo: REPO,
          sha: SHA,
          deps: makeDeps({
            listCiRuns: async () => [
              { databaseId: 12, headSha: SHA, status: 'completed', conclusion },
            ],
          }),
        }),
      conclusion
        ? /Saw: failure; wanted success/
        : /Saw: no conclusion; wanted success/,
    )
  }

  // Generic ci-gates.yml policy
  const genericPolicy: CiWorkflowPolicy = {
    workflow: 'ci-gates.yml',
    jobs: [],
  }
  const gateRunId = await readPassingExactCiRun({
    branch: BRANCH,
    repo: REPO,
    sha: SHA,
    policy: genericPolicy,
    requiredJobs: ['Build'],
    deps: makeDeps({
      listCiRuns: async () => [
        {
          databaseId: 21,
          headSha: SHA,
          workflowPath: '.github/workflows/ci-gates.yml',
          branch: BRANCH,
          repository: REPO,
          status: 'completed',
          conclusion: 'success',
        },
      ],
      listCiJobs: async () => [{ name: 'Build', conclusion: 'success' }],
    }),
  })
  assert.equal(gateRunId, 21)

  // Generic / non-Check failure modes via assertEveryCiJobSucceeded
  const badJobLists: Array<{ jobs: unknown[]; expected: RegExp }> = [
    { jobs: [], expected: /Saw: no jobs/ },
    { jobs: [null], expected: /Saw: malformed job record/ },
    { jobs: [{ name: 'A' }], expected: /Saw: malformed job record/ },
    {
      jobs: [
        { name: 'A', conclusion: 'success' },
        { name: 'A', conclusion: 'success' },
      ],
      expected: /Saw: duplicate job A/,
    },
    {
      jobs: [{ name: 'A', conclusion: 'failure' }],
      expected: /Saw: A concluded failure/,
    },
    {
      jobs: [{ name: 'A', conclusion: 'success' }],
      expected: /Saw: missing required jobs \(Build\)/,
    },
  ]

  for (const { jobs, expected } of badJobLists) {
    await assert.rejects(
      () =>
        readPassingExactCiRun({
          branch: BRANCH,
          repo: REPO,
          sha: SHA,
          requiredJobs: ['Build'],
          deps: makeDeps({
            listCiRuns: async () => [
              {
                databaseId: 22,
                headSha: SHA,
                status: 'completed',
                conclusion: 'success',
              },
            ],
            listCiJobs: async () => jobs,
          }),
        }),
      expected,
    )
  }
})

test('readPassingExactCiRun validates legacy Check + matrix jobs', async () => {
  // Missing Check or requiredJobs
  await assert.rejects(
    () =>
      readPassingExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        requiredJobs: ['Extra'],
        deps: makeDeps({
          listCiRuns: async () => [
            {
              databaseId: 30,
              headSha: SHA,
              status: 'completed',
              conclusion: 'success',
            },
          ],
          listCiJobs: async () => [
            { name: 'Check', conclusion: 'success', steps: [] },
          ],
        }),
      }),
    /missing or skipped required jobs \(Extra\)/,
  )

  // Check step itself not success, or missing steps array
  await assert.rejects(
    () =>
      readPassingExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        deps: makeDeps({
          listCiRuns: async () => [
            {
              databaseId: 31,
              headSha: SHA,
              status: 'completed',
              conclusion: 'success',
            },
          ],
          listCiJobs: async () => [{ name: 'Check', conclusion: 'success' }],
        }),
      }),
    /missing or unsuccessful gate steps/,
  )

  // Affected changes failed
  await assert.rejects(
    () =>
      readPassingExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        deps: makeDeps({
          listCiRuns: async () => [
            {
              databaseId: 32,
              headSha: SHA,
              status: 'completed',
              conclusion: 'success',
            },
          ],
          listCiJobs: async () => [
            {
              name: 'Check',
              conclusion: 'success',
              steps: [
                { name: 'Check', conclusion: 'success' },
                { name: 'Test affected changes', conclusion: 'failure' },
              ],
            },
          ],
        }),
      }),
    /missing or unsuccessful gate steps/,
  )

  // Matrix job Run tests failed
  await assert.rejects(
    () =>
      readPassingExactCiRun({
        branch: BRANCH,
        repo: REPO,
        sha: SHA,
        deps: makeDeps({
          listCiRuns: async () => [
            {
              databaseId: 33,
              headSha: SHA,
              status: 'completed',
              conclusion: 'success',
            },
          ],
          listCiJobs: async () => makeMatrixJobs({ failMacRunTests: true }),
        }),
      }),
    /missing or unsuccessful gate steps/,
  )

  // Matrix jobs all pass
  const okId = await readPassingExactCiRun({
    branch: BRANCH,
    repo: REPO,
    sha: SHA,
    deps: makeDeps({
      listCiRuns: async () => [
        {
          databaseId: 34,
          headSha: SHA,
          status: 'completed',
          conclusion: 'success',
        },
      ],
      listCiJobs: async () => makeMatrixJobs(),
    }),
  })
  assert.equal(okId, 34)
})

test('validateCiWorkflowJobs checks empty policy, malformed/duplicate/missing/unexpected jobs, and steps', () => {
  assert.throws(
    () => validateCiWorkflowJobs(1, [], { workflow: 'ci.yml', jobs: [] }),
    /workflow policy has no jobs/,
  )

  const policy: CiWorkflowPolicy = {
    workflow: 'ci.yml',
    jobs: [
      { name: 'Build', required: true, steps: ['Compile'] },
      { name: 'Notes', required: false, steps: [] },
    ],
  }

  assert.throws(
    () => validateCiWorkflowJobs(1, ['bad'], policy),
    /malformed job list/,
  )

  assert.throws(
    () =>
      validateCiWorkflowJobs(
        1,
        [
          { name: 'Build', conclusion: 'success' },
          { name: 'Build', conclusion: 'success' },
        ],
        policy,
      ),
    /duplicate job Build/,
  )

  assert.throws(
    () =>
      validateCiWorkflowJobs(
        1,
        [{ name: 'Build', conclusion: 'failure' }],
        policy,
      ),
    /missing or unsuccessful job Build/,
  )

  assert.throws(
    () =>
      validateCiWorkflowJobs(
        1,
        [{ name: 'Build', conclusion: 'success', steps: [] }],
        policy,
      ),
    /missing or unsuccessful step Build\/Compile/,
  )

  assert.throws(
    () =>
      validateCiWorkflowJobs(
        1,
        [
          {
            name: 'Build',
            conclusion: 'success',
            steps: [
              { name: 'Compile', conclusion: 'success' },
              { name: 'Compile', conclusion: 'success' },
            ],
          },
        ],
        policy,
      ),
    /missing or unsuccessful step Build\/Compile/,
  )

  assert.throws(
    () =>
      validateCiWorkflowJobs(
        1,
        [
          {
            name: 'Build',
            conclusion: 'success',
            steps: [{ name: 'Compile', conclusion: 'success' }],
          },
          { name: 'Sneaky', conclusion: 'success', steps: [] },
        ],
        policy,
      ),
    /unexpected job Sneaky/,
  )

  validateCiWorkflowJobs(
    1,
    [
      {
        name: 'Build',
        conclusion: 'success',
        steps: [{ name: 'Compile', conclusion: 'success' }],
      },
    ],
    policy,
  )
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { RunnerImagePolicy } from '../../../../.vowen/scripts/github/runner-images.mts'
import {
  planRunnerWorkflowChanges,
  rewriteRunnerWorkflow,
  runnerWorkflowFiles,
  runnerWorkflowPolicyProblems,
} from '../../../../.vowen/scripts/github/runner-workflows.mts'

function makePolicy(overrides?: {
  linuxLabel?: string
  linuxPrev?: string[]
  windowsLabel?: string
  windowsPrev?: string[]
}): RunnerImagePolicy {
  return {
    locations: [
      {
        file: '.github/workflows/ci.yml',
        path: ['jobs', 'check', 'runs-on'],
        role: 'linux-x64',
      },
      {
        file: '.github/workflows/ci.yml',
        path: ['jobs', 'expr', 'runs-on'],
        role: 'linux-x64',
      },
      {
        file: '.github/workflows/ci.yml',
        path: ['jobs', 'test', 'strategy', 'matrix', 'os', 0],
        role: 'linux-x64',
      },
      {
        file: '.github/workflows/ci.yml',
        path: [
          'jobs',
          'include-test',
          'strategy',
          'matrix',
          'include',
          1,
          'runner',
        ],
        role: 'windows-x64',
      },
      {
        file: '.github/workflows/ci.yml',
        path: ['jobs', 'missing-role', 'runs-on'],
        role: 'macos-arm64',
      },
    ],
    roles: {
      'linux-x64': {
        aliases: ['ubuntu-latest'],
        architecture: 'x64',
        channel: 'ubuntu26',
        label: overrides?.linuxLabel ?? 'ubuntu-26.04',
        os: 'ubuntu',
        previousLabels: overrides?.linuxPrev,
        publishedAt: '2026-10-13T10:35:30Z',
        release: 'ubuntu26/20261012.163',
        variant: '',
      },
      'windows-x64': {
        aliases: ['windows-latest'],
        architecture: 'x64',
        channel: 'win25-vs2026',
        label: overrides?.windowsLabel ?? 'windows-2025',
        os: 'windows',
        previousLabels: overrides?.windowsPrev,
        publishedAt: '2026-10-14T10:41:28Z',
        release: 'win25-vs2026/20261007.264',
        variant: '',
      },
    },
    schemaVersion: 1,
  }
}

test('runnerWorkflowPolicyProblems reports invalid YAML, previous labels in scalars/expressions/matrices, and ambiguous selectors', () => {
  const policy = makePolicy({
    linuxLabel: 'ubuntu-26.04',
    linuxPrev: ['ubuntu-24.04', 'ubuntu-26.04'],
    windowsLabel: 'windows-2025',
    windowsPrev: ['windows-2022'],
  })

  assert.deepEqual(
    runnerWorkflowPolicyProblems(
      'jobs:\n  check:\n    runs-on: [unclosed\n',
      '.github/workflows/ci.yml',
      policy,
    ),
    ['.github/workflows/ci.yml: invalid YAML'],
  )

  const staleSource = [
    'jobs:',
    '  check:',
    '    runs-on: ubuntu-24.04',
    '  expr:',
    '    runs-on: ${{ inputs.use_alt && "ubuntu-24.04" || \'ubuntu-22.04\' }}',
    '  test:',
    '    strategy:',
    '      matrix:',
    '        os:',
    '          - ubuntu-24.04',
    '          - macos-26',
    '  include-test:',
    '    strategy:',
    '      matrix:',
    '        include:',
    '          - runner: ubuntu-26.04',
    '          - runner: windows-2022',
    '  missing-role:',
    '    runs-on: macos-26',
  ].join('\n')

  assert.deepEqual(
    runnerWorkflowPolicyProblems(
      staleSource,
      '.github/workflows/ci.yml',
      policy,
    ),
    [
      '.github/workflows/ci.yml: managed linux-x64 baseline must use ubuntu-26.04',
      '.github/workflows/ci.yml: managed linux-x64 baseline must use ubuntu-26.04',
      '.github/workflows/ci.yml: managed linux-x64 baseline must use ubuntu-26.04',
      '.github/workflows/ci.yml: managed windows-x64 baseline must use windows-2025',
    ],
  )

  // Non-sequence matrix, non-scalar node, and clean current baseline produce no problems.
  const cleanSource = [
    'jobs:',
    '  check:',
    '    runs-on: ubuntu-26.04',
    '  expr:',
    '    runs-on: 123',
    '  test:',
    '    strategy:',
    '      matrix:',
    '        os: not-a-sequence',
    '  include-test:',
    '    strategy:',
    '      matrix:',
    '        include:',
    '          - runner: macos-26',
  ].join('\n')
  assert.deepEqual(
    runnerWorkflowPolicyProblems(
      cleanSource,
      '.github/workflows/ci.yml',
      policy,
    ),
    [],
  )

  // Also cover undefined previousLabels.
  assert.deepEqual(
    runnerWorkflowPolicyProblems(
      'jobs:\n  check:\n    runs-on: ubuntu-24.04\n',
      '.github/workflows/ci.yml',
      makePolicy(),
    ),
    [],
  )

  // Ambiguous matrix selector throws.
  const ambiguousSource = [
    'jobs:',
    '  test:',
    '    strategy:',
    '      matrix:',
    '        os:',
    '          - ubuntu-26.04',
    '          - ubuntu-24.04',
  ].join('\n')
  assert.throws(
    () =>
      runnerWorkflowPolicyProblems(
        ambiguousSource,
        '.github/workflows/ci.yml',
        policy,
      ),
    /Runner selector is ambiguous/u,
  )
})

test('rewriteRunnerWorkflow updates scalar, expression, and matrix nodes while preserving formatting and throwing on invalid inputs', () => {
  const before = makePolicy({
    linuxLabel: 'ubuntu-24.04',
    linuxPrev: ['ubuntu-22.04'],
    windowsLabel: 'windows-2022',
  })
  // Remove missing-role location for valid rewrite tests.
  before.locations = before.locations.slice(0, 4)

  const after = makePolicy({
    linuxLabel: 'ubuntu-26.04',
    linuxPrev: ['ubuntu-22.04', 'ubuntu-24.04'],
    windowsLabel: 'windows-2025',
    windowsPrev: ['windows-2022'],
  })
  after.locations = before.locations

  const source = [
    'jobs:',
    '  check:',
    '    runs-on: "ubuntu-24.04" # keep comment',
    '  expr:',
    '    runs-on: ${{ inputs.alt && \'ubuntu-24.04\' || "ubuntu-latest" }}',
    '  test:',
    '    strategy:',
    '      matrix:',
    '        os:',
    '          - ubuntu-22.04',
    '  include-test:',
    '    strategy:',
    '      matrix:',
    '        include:',
    '          - runner: 42',
    '          - runner: windows-2022',
  ].join('\n')

  const rewritten = rewriteRunnerWorkflow(
    source,
    '.github/workflows/ci.yml',
    before,
    after,
  )
  assert.equal(
    rewritten,
    [
      'jobs:',
      '  check:',
      '    runs-on: "ubuntu-26.04" # keep comment',
      '  expr:',
      '    runs-on: ${{ inputs.alt && \'ubuntu-26.04\' || "ubuntu-26.04" }}',
      '  test:',
      '    strategy:',
      '      matrix:',
      '        os:',
      '          - ubuntu-26.04',
      '  include-test:',
      '    strategy:',
      '      matrix:',
      '        include:',
      '          - runner: 42',
      '          - runner: windows-2025',
    ].join('\n'),
  )

  // No-op rewrite when label did not change and no alias matched.
  const samePolicy = makePolicy({ linuxLabel: 'ubuntu-26.04' })
  samePolicy.locations = [before.locations[0]!]
  const unchanged = 'jobs:\n  check:\n    runs-on: ubuntu-26.04\n'
  assert.equal(
    rewriteRunnerWorkflow(
      unchanged,
      '.github/workflows/ci.yml',
      samePolicy,
      samePolicy,
    ),
    unchanged,
  )

  // Non-matching expression does not alter value.
  const nonMatchingExpr =
    'jobs:\n  check:\n    runs-on: ${{ inputs.os || "self-hosted" }}\n'
  assert.equal(
    rewriteRunnerWorkflow(
      nonMatchingExpr,
      '.github/workflows/ci.yml',
      before,
      after,
    ),
    nonMatchingExpr,
  )

  // Invalid YAML throws.
  assert.throws(
    () =>
      rewriteRunnerWorkflow(
        'jobs:\n  check: [unclosed\n',
        '.github/workflows/ci.yml',
        before,
        after,
      ),
    /Runner workflow is invalid/u,
  )

  // Missing role throws.
  const missingRoleBefore = makePolicy()
  assert.throws(
    () =>
      rewriteRunnerWorkflow(
        'jobs:\n  missing-role:\n    runs-on: macos-26\n',
        '.github/workflows/ci.yml',
        missingRoleBefore,
        after,
      ),
    /Runner role is missing/u,
  )
})

test('runnerWorkflowFiles and planRunnerWorkflowChanges discover workflows across template and live modes', t => {
  const rootNoTemplate = mkdtempSync(path.join(os.tmpdir(), 'runner-wf-live-'))
  t.after(() => rmSync(rootNoTemplate, { force: true, recursive: true }))

  // Neither template nor .github/workflows exists.
  assert.deepEqual(runnerWorkflowFiles(rootNoTemplate), [])

  const liveDir = path.join(rootNoTemplate, '.github/workflows/nested')
  mkdirSync(liveDir, { recursive: true })
  const liveCi = path.join(rootNoTemplate, '.github/workflows/ci.yml')
  const liveYaml = path.join(liveDir, 'sub.yaml')
  writeFileSync(liveCi, 'jobs:\n  check:\n    runs-on: ubuntu-24.04\n')
  writeFileSync(liveYaml, 'jobs:\n  other:\n    runs-on: ubuntu-24.04\n')
  writeFileSync(
    path.join(rootNoTemplate, '.github/workflows/README.md'),
    '# ignore',
  )

  assert.deepEqual(
    runnerWorkflowFiles(rootNoTemplate).toSorted(),
    [liveCi, liveYaml].toSorted(),
  )

  const before = makePolicy({ linuxLabel: 'ubuntu-24.04' })
  before.locations = [before.locations[0]!]
  const after = makePolicy({
    linuxLabel: 'ubuntu-26.04',
    linuxPrev: ['ubuntu-24.04'],
  })
  after.locations = before.locations

  const liveChanges = planRunnerWorkflowChanges(rootNoTemplate, before, after)
  assert.deepEqual(liveChanges, [
    {
      after: 'jobs:\n  check:\n    runs-on: ubuntu-26.04\n',
      before: 'jobs:\n  check:\n    runs-on: ubuntu-24.04\n',
      file: liveCi,
    },
  ])

  // Template mode: only live files present in preset/universal/.github/workflows are included.
  const rootWithTemplate = mkdtempSync(
    path.join(os.tmpdir(), 'runner-wf-template-'),
  )
  t.after(() => rmSync(rootWithTemplate, { force: true, recursive: true }))

  const tplWorkflows = path.join(
    rootWithTemplate,
    'template/preset/universal/.github/workflows',
  )
  mkdirSync(tplWorkflows, { recursive: true })
  const tplCi = path.join(tplWorkflows, 'ci.yml')
  writeFileSync(tplCi, 'name: ci\n')
  writeFileSync(path.join(rootWithTemplate, 'template/ignored.yml'), 'a: 1\n')

  // Without live .github/workflows yet, only the template workflow is discovered.
  assert.deepEqual(runnerWorkflowFiles(rootWithTemplate), [tplCi])

  // Now create live .github/workflows with matching file, non-matching file, and subdirectory.
  const tplLive = path.join(rootWithTemplate, '.github/workflows')
  mkdirSync(path.join(tplLive, 'subdir'), { recursive: true })
  const tplLiveCi = path.join(tplLive, 'ci.yml')
  writeFileSync(tplLiveCi, 'name: live ci\n')
  writeFileSync(path.join(tplLive, 'custom-only.yml'), 'name: custom\n')

  assert.deepEqual(
    runnerWorkflowFiles(rootWithTemplate).toSorted(),
    [tplLiveCi, tplCi].toSorted(),
  )
})

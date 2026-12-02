import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDocument } from 'yaml'

import {
  parseActionsLockManifestYaml,
  parseCompositeActionManifestUses,
  parseWorkflowManifestUses,
} from '../../../../../.vowen/scripts/workflow/actions-lock/manifests.mts'

test('parseActionsLockManifestYaml parses valid YAML and rejects oversized or invalid YAML', () => {
  const parsed = parseActionsLockManifestYaml(
    'name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n',
    'ci.yml',
  )
  assert.deepEqual(parsed, {
    name: 'CI',
    on: 'push',
    jobs: {
      test: {
        'runs-on': 'ubuntu-latest',
      },
    },
  })

  const oversized = 'a'.repeat(1024 * 1024 + 1)
  assert.throws(
    () => parseActionsLockManifestYaml(oversized, 'huge.yml'),
    /workflow source exceeds the 1048576-byte limit: huge\.yml/,
  )

  assert.throws(
    () => parseActionsLockManifestYaml('jobs: [unclosed', 'broken.yml'),
    /invalid workflow YAML broken\.yml:/,
  )

  assert.throws(
    () => parseActionsLockManifestYaml('a: 1\na: 2\n', 'dup.yml'),
    /invalid workflow YAML dup\.yml:/,
  )
})

test('parseWorkflowManifestUses extracts reusable workflows and step uses', () => {
  const result = parseWorkflowManifestUses(
    {
      jobs: {
        call: {
          uses: './.github/workflows/reusable.yml',
        },
        empty: {},
        build: {
          steps: [
            { run: 'echo hello' },
            { uses: 'actions/checkout@v4' },
            { uses: 'actions/setup-node@v4' },
          ],
        },
      },
    },
    '.github/workflows/ci.yml',
  )

  assert.deepEqual(result, {
    stepCount: 3,
    uses: [
      {
        raw: './.github/workflows/reusable.yml',
        role: 'reusable-workflow',
      },
      {
        raw: 'actions/checkout@v4',
        role: 'step',
      },
      {
        raw: 'actions/setup-node@v4',
        role: 'step',
      },
    ],
  })
})

test('parseWorkflowManifestUses validates mappings, sequences, and uses types', () => {
  const yamlMap = parseDocument('a: 1').contents
  const yamlSeq = parseDocument('- a').contents

  for (const invalidRoot of [null, 'string', [], yamlMap, yamlSeq]) {
    assert.throws(
      () => parseWorkflowManifestUses(invalidRoot, 'wf.yml'),
      /wf\.yml must be a mapping/,
    )
  }

  assert.throws(
    () => parseWorkflowManifestUses({ jobs: null }, 'wf.yml'),
    /wf\.yml\.jobs must be a mapping/,
  )

  assert.throws(
    () => parseWorkflowManifestUses({ jobs: { build: [] } }, 'wf.yml'),
    /wf\.yml job must be a mapping/,
  )

  assert.throws(
    () =>
      parseWorkflowManifestUses({ jobs: { call: { uses: 123 } } }, 'wf.yml'),
    /wf\.yml job uses must be a string/,
  )

  assert.throws(
    () =>
      parseWorkflowManifestUses(
        { jobs: { build: { steps: 'bad' } } },
        'wf.yml',
      ),
    /wf\.yml job steps must be a sequence/,
  )

  assert.throws(
    () =>
      parseWorkflowManifestUses(
        { jobs: { build: { steps: ['bad'] } } },
        'wf.yml',
      ),
    /wf\.yml step must be a mapping/,
  )

  assert.throws(
    () =>
      parseWorkflowManifestUses(
        { jobs: { build: { steps: [{ uses: { repo: 'a/b' } }] } } },
        'wf.yml',
      ),
    /wf\.yml step uses must be a string/,
  )
})

test('parseCompositeActionManifestUses handles non-composite and composite actions', () => {
  assert.deepEqual(
    parseCompositeActionManifestUses(
      { runs: { using: 'node20', main: 'dist/index.js' } },
      'action.yml',
    ),
    { stepCount: 0, uses: [] },
  )

  assert.deepEqual(
    parseCompositeActionManifestUses(
      {
        runs: {
          using: 'composite',
          steps: [
            { run: 'echo prep', shell: 'bash' },
            { uses: 'actions/checkout@v4' },
            { uses: '$/actions/helper' },
          ],
        },
      },
      '.github/actions/build/action.yml',
    ),
    {
      stepCount: 3,
      uses: [
        { raw: 'actions/checkout@v4', role: 'composite-step' },
        { raw: '$/actions/helper', role: 'composite-step' },
      ],
    },
  )
})

test('parseCompositeActionManifestUses validates manifest, runs, steps, and step uses', () => {
  assert.throws(
    () => parseCompositeActionManifestUses(null, 'action.yml'),
    /action\.yml must be a mapping/,
  )

  assert.throws(
    () => parseCompositeActionManifestUses({ runs: 'node20' }, 'action.yml'),
    /action\.yml\.runs must be a mapping/,
  )

  assert.throws(
    () =>
      parseCompositeActionManifestUses(
        { runs: { using: 'composite', steps: {} } },
        'action.yml',
      ),
    /action\.yml\.runs\.steps must be a sequence/,
  )

  assert.throws(
    () =>
      parseCompositeActionManifestUses(
        { runs: { using: 'composite', steps: [null] } },
        'action.yml',
      ),
    /action\.yml step must be a mapping/,
  )

  assert.throws(
    () =>
      parseCompositeActionManifestUses(
        { runs: { using: 'composite', steps: [{ uses: 42 }] } },
        'action.yml',
      ),
    /action\.yml step uses must be a string/,
  )
})

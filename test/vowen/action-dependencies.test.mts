import assert from 'node:assert/strict'
import test from 'node:test'
import {
  actionManifestProblems,
  actionPackageProblems,
  actionSourceProblems,
} from '../../.vowen/scripts/check/vowen-actions-are-dependency-free.mts'

test('Node built-ins and relative action modules are dependency-free', () => {
  assert.deepEqual(
    actionSourceProblems(
      'action.mjs',
      "import fs from 'node:fs'; import './helper.mjs'; const path = require('node:path')",
    ),
    [],
  )
})

test('npm packages in action code are rejected', () => {
  assert.deepEqual(
    actionSourceProblems('action.mjs', "import cache from '@actions/cache'"),
    ['action.mjs: external module "@actions/cache" is not allowed'],
  )
})

test('non-literal require calls are rejected', () => {
  assert.deepEqual(
    actionSourceProblems('action.cjs', 'require(process.env.ACTION_MODULE)'),
    ['action.cjs: external module "<non-literal require>" is not allowed'],
  )
})

test('composites may call only another local Vowen action', () => {
  assert.deepEqual(
    actionManifestProblems(
      'action.yml',
      'runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/vowen/setup\n',
    ),
    [],
  )
  assert.deepEqual(
    actionManifestProblems(
      'action.yml',
      'runs:\n  using: composite\n  steps:\n    - uses: actions/cache@v4\n',
    ),
    ['action.yml: external action "actions/cache@v4" is not allowed'],
  )
})

test('manifest comments and shell text do not create action references', () => {
  assert.deepEqual(
    actionManifestProblems(
      'action.yml',
      `# uses: actions/checkout@v4\nruns:\n  using: composite\n  steps:\n    - shell: bash\n      run: |\n        echo "uses: actions/cache@v4"\n`,
    ),
    [],
  )
})

test('action package manifests cannot declare runtime dependencies', () => {
  assert.deepEqual(
    actionPackageProblems('package.json', '{"dependencies":{}}'),
    [],
  )
  assert.deepEqual(
    actionPackageProblems(
      'package.json',
      '{"dependencies":{"@actions/cache":"6.2.0"}}',
    ),
    ['package.json: dependencies must be empty for a dependency-free action'],
  )
})

import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  CI_CREDENTIAL_ORGANIZATION,
  CI_SECRET_CREDENTIALS,
} from '../../../../../.vowen/scripts/github/ci/catalog.mts'
import { describeLocalCiRequirements } from '../../../../../.vowen/scripts/ci/local/requirements.mts'

describe('describeLocalCiRequirements', () => {
  test('describes prerequisites, declared and undeclared secrets, and variables', () => {
    const declaredSecret = CI_SECRET_CREDENTIALS[0]!
    const workflow = `
name: Release
on: workflow_dispatch
jobs:
  release:
    runs-on: ubuntu-latest
    env:
      GH: \${{ secrets.GITHUB_TOKEN }}
      DECLARED: \${{ secrets.${declaredSecret.name} }}
      CUSTOM: \${{ secrets.CUSTOM_UNDECLARED_SECRET }}
      RUNNER: \${{ vars.NPM_PUBLISH_RUNNER }}
    steps:
      - run: echo ok
`
    const result = describeLocalCiRequirements(
      '.github/workflows/release.yml',
      workflow,
    )

    assert.equal(Object.getPrototypeOf(result), null)
    assert.equal(result.workflow, '.github/workflows/release.yml')
    assert.equal(result.scope, 'selected-workflow-declarations')
    assert.deepEqual(result.prerequisites, [
      {
        name: 'gh',
        required: true,
        source: 'authenticated gh CLI for --github-token',
      },
      { name: 'docker', required: true, source: 'Docker daemon' },
      {
        name: 'run-local-ci',
        required: true,
        source: 'workspace installation',
      },
    ])

    const byName = new Map(result.secrets.map(secret => [secret.name, secret]))
    const ghSecret = byName.get('GITHUB_TOKEN')
    assert.ok(ghSecret)
    assert.equal(Object.getPrototypeOf(ghSecret), null)
    assert.equal(ghSecret.purpose, undefined)
    assert.equal(ghSecret.declaredOrganization, undefined)
    assert.deepEqual(ghSecret.sources, [
      { kind: 'github-cli', reference: '--github-token (gh auth)' },
    ])

    const catalogSecret = byName.get(declaredSecret.name)
    assert.ok(catalogSecret)
    assert.equal(catalogSecret.purpose, declaredSecret.purpose)
    assert.equal(catalogSecret.declaredOrganization, CI_CREDENTIAL_ORGANIZATION)
    assert.deepEqual(catalogSecret.sources, [
      { kind: 'environment', reference: declaredSecret.name },
      { kind: 'fnox', reference: declaredSecret.name },
    ])

    const undeclaredSecret = byName.get('CUSTOM_UNDECLARED_SECRET')
    assert.ok(undeclaredSecret)
    assert.equal(undeclaredSecret.purpose, undefined)
    assert.equal(undeclaredSecret.declaredOrganization, undefined)
    assert.deepEqual(undeclaredSecret.sources, [
      { kind: 'environment', reference: 'CUSTOM_UNDECLARED_SECRET' },
      { kind: 'fnox', reference: 'CUSTOM_UNDECLARED_SECRET' },
    ])

    assert.equal(result.variables.length, 1)
    assert.equal(Object.getPrototypeOf(result.variables[0]), null)
    assert.deepEqual(result.variables[0], {
      __proto__: null,
      name: 'NPM_PUBLISH_RUNNER',
      sources: [
        { kind: 'argument', reference: '--var NPM_PUBLISH_RUNNER=<value>' },
      ],
    })
  })

  test('propagates workflow YAML errors', () => {
    assert.throws(
      () => describeLocalCiRequirements('bad.yml', ':\n  [invalid'),
      /Workflow YAML is invalid/,
    )
  })
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  DECLARED_CI_SECRETS,
  DECLARED_CI_VARIABLES,
  RETIRED_SECRETS,
} from '../../../../.vowen/scripts/check/actions-secrets-are-declared.mts'

interface MockState {
  errors: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.workflows-have-no-retired-secrets.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/workflows-have-no-retired-secrets.mts'),
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-wf-secrets-root-'))
const mockState: MockState = {
  errors: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wf-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.workflows-have-no-retired-secrets.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:wf-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflows-have-no-retired-secrets.test.mocks')]
          export function getScriptLogger() {
            return {
              error(msg) { state.errors.push(String(msg)) },
              fail(msg) { state.errors.push(String(msg)) },
              info() {},
              log() {},
              warn() {},
            }
          }
        `,
      }
    }
    if (url === 'mock:wf-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wf-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.workflows-have-no-retired-secrets.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wf-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wf-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wf-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wf-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  checkWorkflowSecrets,
  embeddedWorkflowCredentials,
  main,
  privateWorkflowVariables,
  retiredWorkflowSecrets,
  workflowExpressions,
  workflowVariablesWithoutSecretFallback,
} =
  await import('../../../../.vowen/scripts/check/workflows-have-no-retired-secrets.mts')

afterEach(() => {
  mockState.errors.length = 0
  mockState.repoRoot = tmpRoot
  rmSync(path.join(tmpRoot, '.github'), { force: true, recursive: true })
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('workflows-have-no-retired-secrets', () => {
  it('registers CLI entrypoint via runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
  })

  it('workflowExpressions extracts expressions while respecting single-quoted literals and escapes', () => {
    assert.deepEqual(
      workflowExpressions(
        "prefix ${{ 'it''s }} still quoted' }} mid ${{ vars.APPLE_ID }} ${{ unclosed",
      ),
      [" 'it''s }} still quoted' ", ' vars.APPLE_ID '],
    )
    assert.deepEqual(workflowExpressions('plain text without expressions'), [])
  })

  it('retiredWorkflowSecrets finds retired secrets via dot and bracket syntax and rejects invalid YAML', () => {
    const retired = RETIRED_SECRETS[0]!
    const yaml = `
name: test
jobs:
  build:
    steps:
      - run: echo "ok"
        env:
          A: \${{ secrets.${retired} }}
          B: \${{ secrets['${retired.toLowerCase()}'] }}
          C: \${{ foo.secrets.${retired} }}
          D: \${{ secrets[0] }}
          E: \${{   }}
      - run: echo
        with:
          list:
            - \${{ secrets['${retired.replace('_', "''_")}'] }}
            - 42
            - null
`
    assert.deepEqual(retiredWorkflowSecrets(yaml), [retired])
    assert.throws(
      () => retiredWorkflowSecrets('jobs:\n  build: [unclosed'),
      /Workflow YAML is invalid/,
    )
  })

  it('privateWorkflowVariables detects secret-only names accessed under vars', () => {
    const secretOnly = DECLARED_CI_SECRETS.find(
      name => !DECLARED_CI_VARIABLES.includes(name),
    )!
    const allowedVar = DECLARED_CI_VARIABLES[0]!
    const yaml = `
env:
  GOOD: \${{ vars.${allowedVar} }}
  BAD: \${{ vars.${secretOnly} }}
  BAD_BRACKET: \${{ vars['${secretOnly.toLowerCase()}'] }}
  IGNORED_NESTED: \${{ other.vars.${secretOnly} }}
`
    assert.deepEqual(privateWorkflowVariables(yaml), [secretOnly])
  })

  it('workflowVariablesWithoutSecretFallback enforces secret-first fallback without conjunction escape', () => {
    const yaml = `
env:
  OK_DOT: \${{ secrets.APPLE_ID || vars.APPLE_ID }}
  OK_BRACKET: \${{ secrets['APPLE_TEAM_ID'] || vars['APPLE_TEAM_ID'] }}
  OK_GROUPED: \${{ true && (secrets.VOWEN_PR_APP_ID || vars.VOWEN_PR_APP_ID) }}
  OK_CALL_DEPTH: \${{ format('{0}', a && b) && (secrets.VOWEN_PR_APP_ID || vars.VOWEN_PR_APP_ID) }}
  OK_CALL: \${{ format('{0}', a && b, (secrets.VOWEN_RELEASE_APP_ID || vars.VOWEN_RELEASE_APP_ID)) }}
  OK_NO_CONJUNCTION_PARENS: \${{ ((secrets.VOWEN_ACTIONS_CLIENT_ID || vars.VOWEN_ACTIONS_CLIENT_ID)) }}
  UNBALANCED: \${{ ) secrets.APPLE_ID || vars.APPLE_ID }}
  BAD_BARE: \${{ vars.APPLE_ID }}
  BAD_CONJUNCTION: \${{ true && secrets.APPLE_TEAM_ID || vars.APPLE_TEAM_ID }}
  BAD_OUTER_DISJUNCTION_AFTER_AND: \${{ a && b || (secrets.VOWEN_PR_CLIENT_ID || vars.VOWEN_PR_CLIENT_ID) }}
  BAD_MISMATCH: \${{ secrets.APPLE_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
  NESTED_IGNORED: \${{ ctx.vars.APPLE_ID }}
  NON_ARRAY_PROP: \${{ vars[0] }}
list:
  - \${{ vars['VOWEN_ACTIONS_APP_ID'] }}
  - 123
  - true
`
    assert.deepEqual(workflowVariablesWithoutSecretFallback(yaml), [
      'APPLE_ID',
      'APPLE_TEAM_ID',
      'VOWEN_PR_CLIENT_ID',
      'VOWEN_RELEASE_CLIENT_ID',
    ])
    assert.throws(
      () => workflowVariablesWithoutSecretFallback('bad: [1, 2'),
      /Workflow YAML is invalid/,
    )
  })

  it('embeddedWorkflowCredentials detects app IDs, literals, and input defaults', () => {
    const fakeIv1 = 'Iv1.0123456789abcdef'
    const fakeIv23 = 'Iv23AbCdEfGhIjKlMnOp'
    const yaml = `
# comment with ${fakeIv1}
on:
  workflow_dispatch:
    inputs:
      client-id:
        default: some-client-id
      payload-token-client-id:
        default: ""
      APPLE_ID:
        description: empty default
env:
  APPLE_TEAM_ID: 123456
  SOCKET_API_TOKEN: literal-token
  APPLE_ID: "   "
  VOWEN_PR_APP_ID: \${{ secrets.VOWEN_PR_APP_ID || vars.VOWEN_PR_APP_ID }}
  NORMAL_KEY: safe-literal
steps:
  - env:
      VOWEN_RELEASE_CLIENT_ID: ${fakeIv23}
`
    assert.deepEqual(embeddedWorkflowCredentials(yaml), [
      'APPLE_TEAM_ID literal',
      'GitHub App client identifier literal',
      'SOCKET_API_TOKEN literal',
      'VOWEN_RELEASE_CLIENT_ID literal',
      'client-id input default',
    ])
    assert.throws(
      () => embeddedWorkflowCredentials('unclosed: {'),
      /Workflow YAML is invalid/,
    )
  })

  it('checkWorkflowSecrets scans nested YAML files and ignores non-YAML files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wf-scan-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const nestedDir = path.join(dir, 'workflows', 'nested')
    mkdirSync(nestedDir, { recursive: true })
    writeFileSync(path.join(dir, 'README.txt'), 'secrets.ANTHROPIC_API_KEY\n')

    const cleanFile = path.join(nestedDir, 'clean.yml')
    writeFileSync(
      cleanFile,
      'env:\n  ID: ${{ secrets.APPLE_ID || vars.APPLE_ID }}\n',
    )

    const secretOnly = DECLARED_CI_SECRETS.find(
      name => !DECLARED_CI_VARIABLES.includes(name),
    )!
    const dirtyFile = path.join(nestedDir, 'dirty.yaml')
    writeFileSync(
      dirtyFile,
      `env:\n  R: \${{ secrets.${RETIRED_SECRETS[0]} }}\n  P: \${{ vars.${secretOnly} }}\n  F: \${{ vars.APPLE_ID }}\n  APPLE_TEAM_ID: literal-team\n`,
    )

    assert.deepEqual(checkWorkflowSecrets(dir), [
      `${dirtyFile}: ${RETIRED_SECRETS[0]}`,
      `${dirtyFile}: APPLE_TEAM_ID literal`,
      `${dirtyFile}: vars.${secretOnly}`,
      `${dirtyFile}: vars.APPLE_ID without secrets.APPLE_ID fallback`,
    ])
  })

  it('main handles missing .github, clean .github, and failing findings', () => {
    assert.equal(main(), 0)
    assert.equal(mockState.errors.length, 0)

    const workflowsDir = path.join(tmpRoot, '.github', 'workflows')
    mkdirSync(workflowsDir, { recursive: true })
    const wfFile = path.join(workflowsDir, 'ci.yml')
    writeFileSync(wfFile, 'on: push\n')
    assert.equal(main(), 0)
    assert.equal(mockState.errors.length, 0)

    writeFileSync(
      wfFile,
      `env:\n  BAD: \${{ secrets.${RETIRED_SECRETS[0]} }}\n`,
    )
    assert.equal(main(), 1)
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /Invalid workflow credentials/)
  })
})

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  LOCAL_CI_WORKFLOW_ADAPTER_FILES,
  LOCAL_CI_WORKFLOW_PRELOAD,
  adaptLocalCiContainerEnvironment,
  adaptLocalCiRunCommandSource,
  adaptLocalCiWorkflowParserSource,
  adaptLocalCiWorkflowSteps,
  extendLocalCiWorkflowSchema,
  readLocalCiWorkflowSource,
  validateLocalCiWorkflowCacheModes,
} from '../../../../../.vowen/scripts/ci/local/workflow-adapter.mts'

function buildMinimalSchema(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    definitions: {
      'workflow-root': { mapping: { properties: { name: 'string' } } },
      'workflow-root-strict': { mapping: { properties: { name: 'string' } } },
      'job-factory': { mapping: { properties: { name: 'string' } } },
      'workflow-job': { mapping: { properties: { name: 'string' } } },
      ...overrides,
    },
  }
}

function buildPinnedParserSource(): string {
  return [
    'function buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext) {',
    '  return expandExpressions(String(v), repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext, envContext)',
    '}',
    'export async function getWorkflowTemplate(filePath) {',
    '  return filePath',
    '}',
    'export async function parseWorkflowSteps(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars) {',
    '  await getWorkflowTemplate(filePath)',
    '  const stepEnv = buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext)',
    '  const a = expandExpressions(s1, runnerContext, stepEnv)',
    '  const b = expandExpressions(s2, runnerContext, stepEnv)',
    '  const c = expandExpressions(s3, runnerContext, stepEnv)',
    '  const d = expandExpressions(s4, runnerContext, stepEnv)',
    '  const e = expandExpressions(s5, runnerContext, stepEnv)',
    '  return [a, b, c, d, e]',
    '}',
  ].join('\n')
}

function buildPinnedRunCommandSource(): string {
  return [
    'function makeCtx1() {',
    '  return {',
    '    sha: realHeadSha,',
    '  }',
    '}',
    'function makeCtx2() {',
    '  return {',
    '    sha: realHeadSha,',
    '  }',
    '}',
    'async function runAll() {',
    '  await parseWorkflowSteps(workflowPath, options.spec.jobId, secrets, undefined, undefined, undefined, options.vars)',
    '  await parseWorkflowSteps(ej.workflowPath, actualTaskName, secrets, ej.matrixContext, undefined, inputsContext, vars)',
    '  expandExpressions(v, repoRoot, secrets, undefined, undefined, undefined, vars)',
    '  expandExpressions(v, repoRoot, secrets, undefined, needsContext, undefined, vars)',
    '  await parseWorkflowSteps(ej.workflowPath, actualTaskName, secrets, matrixContext, needsContext, inputsContext, vars)',
    '        if (result.outputs && Object.keys(result.outputs).length > 0) {',
    '            const outputDefs = parseJobOutputDefs(ej.workflowPath, actualTaskName);',
    '            if (Object.keys(outputDefs).length > 0) {',
    '                result.outputs = resolveJobOutputs(outputDefs, result.outputs);',
    '            }',
    '        }',
    '}',
  ].join('\n')
}

test('adapter file constants point to expected local CI files', () => {
  assert.ok(LOCAL_CI_WORKFLOW_PRELOAD.endsWith('workflow-preload.mts'))
  assert.ok(LOCAL_CI_WORKFLOW_ADAPTER_FILES.includes(LOCAL_CI_WORKFLOW_PRELOAD))
  assert.equal(LOCAL_CI_WORKFLOW_ADAPTER_FILES.length, 6)
})

test('validateLocalCiWorkflowCacheModes accepts non-object YAML and workflows without jobs', () => {
  assert.doesNotThrow(() => validateLocalCiWorkflowCacheModes('null'))
  assert.doesNotThrow(() => validateLocalCiWorkflowCacheModes('- one\n- two\n'))
  assert.doesNotThrow(() =>
    validateLocalCiWorkflowCacheModes('name: test\ncache-mode: read\n'),
  )
  assert.doesNotThrow(() =>
    validateLocalCiWorkflowCacheModes('name: test\njobs:\n  - invalid\n'),
  )
})

test('validateLocalCiWorkflowCacheModes validates workflow and job cache modes', () => {
  assert.doesNotThrow(() =>
    validateLocalCiWorkflowCacheModes(`
name: ci
cache-mode: none
jobs:
  ignored: null
  build:
    cache-mode: write-only
    steps:
      - run: echo "\${{ env.OTHER }}"
`),
  )

  assert.throws(
    () => validateLocalCiWorkflowCacheModes('cache-mode: bogus\n'),
    /Local CI cache mode is invalid\. Where: workflow\./,
  )

  assert.throws(
    () =>
      validateLocalCiWorkflowCacheModes(`
jobs:
  build:
    cache-mode: 123
`),
    /Local CI cache mode is invalid\. Where: job build\./,
  )
})

test('validateLocalCiWorkflowCacheModes rejects reusable workflows with cache-mode', () => {
  assert.throws(
    () =>
      validateLocalCiWorkflowCacheModes(`
cache-mode: read
jobs:
  reuse:
    uses: org/repo/.github/workflows/shared.yml@main
`),
    /Local CI cannot enforce a reusable workflow cache cap\. Where: job reuse\./,
  )

  assert.throws(
    () =>
      validateLocalCiWorkflowCacheModes(`
jobs:
  reuse:
    cache-mode: write
    uses: org/repo/.github/workflows/shared.yml@main
`),
    /Local CI cannot enforce a reusable workflow cache cap\. Where: job reuse\./,
  )

  assert.doesNotThrow(() =>
    validateLocalCiWorkflowCacheModes(`
jobs:
  reuse:
    uses: org/repo/.github/workflows/shared.yml@main
`),
  )
})

test('validateLocalCiWorkflowCacheModes rejects ACTIONS_CACHE_MODE expressions and handles cycles', () => {
  assert.throws(
    () =>
      validateLocalCiWorkflowCacheModes(`
jobs:
  build:
    steps:
      - run: echo "\${{ env.ACTIONS_CACHE_MODE }}"
`),
    /Local CI cannot expand the cache mode in workflow expressions\./,
  )

  assert.throws(
    () =>
      validateLocalCiWorkflowCacheModes(`
jobs:
  build:
    if: \${{ ENV['ACTIONS_CACHE_MODE'] == 'read' }}
    steps:
      - run: echo ok
`),
    /Local CI cannot expand the cache mode in workflow expressions\./,
  )

  assert.doesNotThrow(() =>
    validateLocalCiWorkflowCacheModes(`
x-shared: &shared
  a: 1
jobs:
  build:
    env: *shared
    steps:
      - run: echo ok
`),
  )
})

test('extendLocalCiWorkflowSchema injects vowen cache-mode definitions and rejects altered schemas', () => {
  assert.throws(
    () => extendLocalCiWorkflowSchema('null'),
    /Local CI parser schema is unavailable\./,
  )
  assert.throws(
    () => extendLocalCiWorkflowSchema('{"definitions": null}'),
    /Local CI parser schema is unavailable\./,
  )

  for (const name of [
    'workflow-root',
    'workflow-root-strict',
    'job-factory',
    'workflow-job',
  ]) {
    const missingDef = buildMinimalSchema()
    delete (missingDef.definitions as Record<string, unknown>)[name]
    assert.throws(
      () => extendLocalCiWorkflowSchema(JSON.stringify(missingDef)),
      new RegExp(`Local CI parser schema changed\\. Where: ${name}\\.`),
    )

    const existingCacheMode = buildMinimalSchema({
      [name]: { mapping: { properties: { 'cache-mode': 'string' } } },
    })
    assert.throws(
      () => extendLocalCiWorkflowSchema(JSON.stringify(existingCacheMode)),
      new RegExp(`Local CI parser schema changed\\. Where: ${name}\\.`),
    )
  }

  const extended = JSON.parse(
    extendLocalCiWorkflowSchema(JSON.stringify(buildMinimalSchema())),
  ) as {
    definitions: Record<string, Record<string, unknown>>
  }
  assert.deepEqual(extended.definitions['vowen-cache-mode'], {
    'one-of': [
      'vowen-cache-mode-none',
      'vowen-cache-mode-read',
      'vowen-cache-mode-write',
      'vowen-cache-mode-write-only',
    ],
  })
  assert.deepEqual(extended.definitions['vowen-cache-mode-read'], {
    string: { constant: 'read' },
  })
  assert.equal(
    (
      extended.definitions['workflow-job']!['mapping'] as {
        properties: Record<string, unknown>
      }
    ).properties['cache-mode'],
    'vowen-cache-mode',
  )
})

test('adaptLocalCiWorkflowSteps validates jobs, resolves by id or name, and injects ACTIONS_CACHE_MODE', () => {
  assert.throws(
    () => adaptLocalCiWorkflowSteps('name: empty\n', 'build', []),
    /Local CI workflow has no job mapping\./,
  )

  assert.throws(
    () =>
      adaptLocalCiWorkflowSteps(
        'jobs:\n  build:\n    steps: []\n',
        'missing',
        [],
      ),
    /Local CI job was not found\./,
  )

  const originalSteps = [{ Id: 's1', Env: { EXISTING: '1' } }]
  const unchanged = adaptLocalCiWorkflowSteps(
    'jobs:\n  build:\n    steps: []\n',
    'build',
    originalSteps,
  )
  assert.equal(unchanged, originalSteps)

  const byWorkflowMode = adaptLocalCiWorkflowSteps(
    'cache-mode: read\njobs:\n  build:\n    steps: []\n',
    'build',
    originalSteps,
  )
  assert.deepEqual(byWorkflowMode[0]!.Env, {
    EXISTING: '1',
    ACTIONS_CACHE_MODE: 'read',
  })

  const byJobNameOverride = adaptLocalCiWorkflowSteps(
    'cache-mode: read\njobs:\n  build_key:\n    name: Build Display Name\n    cache-mode: write\n    steps: []\n',
    'Build Display Name',
    [{ Id: 's2' }],
  )
  assert.deepEqual(byJobNameOverride[0]!.Env, {
    ACTIONS_CACHE_MODE: 'write',
  })
})

test('readLocalCiWorkflowSource reads and validates workflow files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-workflow-adapter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const validFile = path.join(dir, 'valid.yml')
  const validSource =
    'name: valid\ncache-mode: none\njobs:\n  test:\n    steps: []\n'
  writeFileSync(validFile, validSource)
  assert.equal(readLocalCiWorkflowSource(validFile), validSource)

  const invalidFile = path.join(dir, 'invalid.yml')
  writeFileSync(invalidFile, 'cache-mode: bad\n')
  assert.throws(
    () => readLocalCiWorkflowSource(invalidFile),
    /Local CI cache mode is invalid\./,
  )
})

test('adaptLocalCiContainerEnvironment replaces existing git prompt and zizmor offline vars', () => {
  const env = adaptLocalCiContainerEnvironment([
    'PATH=/usr/bin',
    'GIT_TERMINAL_PROMPT=1',
    'ZIZMOR_OFFLINE=false',
    'HOME=/root',
  ])
  assert.deepEqual(env, [
    'PATH=/usr/bin',
    'HOME=/root',
    'GIT_TERMINAL_PROMPT=0',
    'ZIZMOR_OFFLINE=true',
  ])
})

test('adaptLocalCiWorkflowParserSource rewrites pinned parser spans and rejects mismatches', () => {
  const adapted = adaptLocalCiWorkflowParserSource(buildPinnedParserSource())
  assert.match(
    adapted,
    /async function getWorkflowTemplateOriginal\(filePath\)/,
  )
  assert.match(adapted, /await getWorkflowTemplateOriginal\(filePath\)/)
  assert.match(
    adapted,
    /async function parseWorkflowStepsOriginal\(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars, githubContext\)/,
  )
  assert.equal(
    adapted.split('runnerContext, stepEnv, githubContext)').length - 1,
    5,
  )

  assert.throws(
    () => adaptLocalCiWorkflowParserSource('export function unrelated() {}'),
    /Local CI source changed\. Where: workflow parser step environment\./,
  )
})

test('adaptLocalCiRunCommandSource rewrites pinned run command spans and rejects mismatches', () => {
  const adapted = adaptLocalCiRunCommandSource(buildPinnedRunCommandSource())
  assert.equal(adapted.split("server_url: 'https://github.com',").length - 1, 2)
  assert.match(adapted, /workflowExpressionContext\.githubContext/)
  assert.match(
    adapted,
    /resolveLocalCiJobOutputs\(outputDefs, result\.outputs,/,
  )

  assert.throws(
    () => adaptLocalCiRunCommandSource('sha: realHeadSha,'),
    /Local CI source changed\. Where: Local CI GitHub context construction\./,
  )
})

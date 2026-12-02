import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { pathToFileURL } from 'node:url'

const REPO_ROOT_SYMBOL = Symbol.for('vowen.test.workflowPreload.repoRoot')
const globals = globalThis as Record<symbol, unknown>

const tempRoot = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-workflow-preload-')),
)
globals[REPO_ROOT_SYMBOL] = tempRoot

const runnerDistDir = path.join(
  tempRoot,
  'node_modules',
  'run-local-ci',
  'dist',
)
const dtuDir = path.join(tempRoot, 'node_modules', 'dtu-github-actions')
const schemaPath = path.join(
  tempRoot,
  'node_modules',
  '@actions',
  'workflow-parser',
  'dist',
  'workflow-v1.0.min.json',
)

mkdirSync(path.join(runnerDistDir, 'workflow'), { recursive: true })
mkdirSync(path.join(runnerDistDir, 'commands'), { recursive: true })
mkdirSync(path.join(runnerDistDir, 'docker'), { recursive: true })
mkdirSync(path.join(runnerDistDir, 'runner'), { recursive: true })
mkdirSync(path.join(dtuDir, 'server', 'routes', 'actions'), { recursive: true })
mkdirSync(path.dirname(schemaPath), { recursive: true })

writeFileSync(
  path.join(tempRoot, 'package.json'),
  JSON.stringify({ name: 'temp-vowen', version: '0.0.0', type: 'module' }),
)
writeFileSync(
  path.join(tempRoot, 'node_modules', 'run-local-ci', 'package.json'),
  JSON.stringify({
    name: 'run-local-ci',
    type: 'module',
    exports: { './native-launcher': './dist/native-launcher.js' },
  }),
)
writeFileSync(
  path.join(runnerDistDir, 'native-launcher.js'),
  'export const nativeLauncher = true\n',
)
writeFileSync(
  path.join(dtuDir, 'package.json'),
  JSON.stringify({
    name: 'dtu-github-actions',
    type: 'module',
    exports: { './ephemeral': './ephemeral.js' },
  }),
)
writeFileSync(
  path.join(dtuDir, 'ephemeral.js'),
  'export const ephemeral = true\n',
)

const generatorsPath = path.join(
  dtuDir,
  'server',
  'routes',
  'actions',
  'generators.js',
)
writeFileSync(
  generatorsPath,
  [
    'export function createJobResponse(_req, _payload) {',
    '  return {',
    '    Body: JSON.stringify({',
    '      Variables: { "system.github.token": { Value: "placeholder" } },',
    '      ContextData: { github: { t: 2, d: [{ k: "token", v: { t: 0, s: "placeholder" } }] } },',
    '      MaskHints: [],',
    '    }),',
    '  }',
    '}',
  ].join('\n'),
)

const gitShimPath = path.join(runnerDistDir, 'runner', 'git-shim.js')
writeFileSync(
  gitShimPath,
  [
    'import { writeFileSync } from "node:fs"',
    'import path from "node:path"',
    'export function writeGitShim(directory, sha) {',
    '  writeFileSync(path.join(directory, "git"), "#!/bin/bash\\necho " + sha + "\\n")',
    '}',
  ].join('\n'),
)

const containerConfigPath = path.join(
  runnerDistDir,
  'docker',
  'container-config.js',
)
writeFileSync(
  containerConfigPath,
  [
    'export function buildContainerEnv(options) {',
    '  return [...(options?.extra ?? []), "GIT_TERMINAL_PROMPT=1", "ZIZMOR_OFFLINE=false"]',
    '}',
  ].join('\n'),
)

writeFileSync(
  schemaPath,
  JSON.stringify({
    definitions: {
      'workflow-root': { mapping: { properties: { name: 'string' } } },
      'workflow-root-strict': { mapping: { properties: { name: 'string' } } },
      'job-factory': { mapping: { properties: { name: 'string' } } },
      'workflow-job': { mapping: { properties: { name: 'string' } } },
    },
  }),
)

const parserPath = path.join(runnerDistDir, 'workflow', 'workflow-parser.js')
writeFileSync(
  parserPath,
  [
    'function expandExpressions(v) { return v }',
    'function buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext) {',
    '  const v = "x"',
    '  const envContext = {}',
    '  return { env: expandExpressions(String(v), repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext, envContext), githubContext }',
    '}',
    'export async function getWorkflowTemplate(filePath) {',
    '  return { filePath }',
    '}',
    'export async function parseWorkflowSteps(filePath, taskName, secrets, matrixContext, needsContext, inputsContext, vars) {',
    '  await getWorkflowTemplate(filePath)',
    '  const rawYaml = {}; const rawJob = {}; const rawStep = {}; const repoPath = "."; const runnerContext = {}',
    '  const stepEnv = buildStepEnv(rawYaml, rawJob, rawStep, repoPath, secrets, matrixContext, needsContext, inputsContext, vars, runnerContext)',
    '  expandExpressions("1", runnerContext, stepEnv)',
    '  expandExpressions("2", runnerContext, stepEnv)',
    '  expandExpressions("3", runnerContext, stepEnv)',
    '  expandExpressions("4", runnerContext, stepEnv)',
    '  expandExpressions("5", runnerContext, stepEnv)',
    '  return [{ Id: "step1", Env: { TOKEN_VAL: secrets?.MY_SECRET ?? "" }, token: githubContext?.token ?? "" }]',
    '}',
  ].join('\n'),
)

const runCommandPath = path.join(runnerDistDir, 'commands', 'run.js')
writeFileSync(
  runCommandPath,
  [
    'export function createRunContext(realHeadSha) {',
    '  return [',
    '    {',
    '      sha: realHeadSha,',
    '    },',
    '    {',
    '      sha: realHeadSha,',
    '    },',
    '  ]',
    '}',
    'export async function sampleRun() {',
    '  const workflowPath = "a"; const options = { spec: { jobId: "j" }, vars: {} }; const secrets = { GITHUB_TOKEN: "tok123" }',
    '  const workflowExpressionContext = { githubContext: {} }; const workflowGithubContext = {}',
    '  const ej = { workflowPath, matrixContext: {} }; const actualTaskName = "j"; const inputsContext = {}; const vars = {}; const repoRoot = "."; const needsContext = {}; const matrixContext = {}',
    '  const parseWorkflowSteps = async (...args) => args',
    '  const expandExpressions = v => v',
    '  const parseJobOutputDefs = () => ({ out: "${{ steps.s.outputs.val }}" })',
    '  const result = { outputs: { val: "ok" } }',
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
    '  return result',
    '}',
  ].join('\n'),
)

const passthroughPath = path.join(tempRoot, 'passthrough.mjs')
writeFileSync(passthroughPath, 'export const passthroughValue = 42\n')

const workflowFile = path.join(tempRoot, 'ci.yml')
writeFileSync(
  workflowFile,
  'name: test\ncache-mode: read\njobs:\n  build:\n    steps: []\n',
)

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.workflowPreload.repoRoot')
export const REPO_ROOT = globalThis[sym]
`)}`

const secretsValidatorMockUrl = `data:text/javascript,${encodeURIComponent(`
export function validateLocalCiJobGenerator() {}
`)}`

const gitShimValidatorMockUrl = `data:text/javascript,${encodeURIComponent(`
export function validateLocalCiGitShimModule() {}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ci/local/workflow-preload.mts',
      )
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === './secrets.mts') {
        return { shortCircuit: true, url: secretsValidatorMockUrl }
      }
      if (specifier === './git/shim.mts') {
        return { shortCircuit: true, url: gitShimValidatorMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
  delete globals[REPO_ROOT_SYMBOL]
})

await import('../../../../../.vowen/scripts/ci/local/workflow-preload.mts')

test('workflow-preload hooks container config, schema, job generator, git shim, run command, parser, and passes through other modules', async () => {
  const containerMod = (await import(
    pathToFileURL(containerConfigPath).href
  )) as {
    buildContainerEnv: (options?: { extra?: string[] }) => string[]
  }
  assert.deepEqual(containerMod.buildContainerEnv({ extra: ['KEEP=yes'] }), [
    'KEEP=yes',
    'GIT_TERMINAL_PROMPT=0',
    'ZIZMOR_OFFLINE=true',
  ])

  const schemaMod = (await import(pathToFileURL(schemaPath).href)) as {
    default: { definitions: Record<string, unknown> }
  }
  assert.ok('vowen-cache-mode' in schemaMod.default.definitions)

  const shimDir = path.join(tempRoot, 'shim-out')
  mkdirSync(shimDir, { recursive: true })
  const gitShimMod = (await import(pathToFileURL(gitShimPath).href)) as {
    writeGitShim: (directory: string, sha: string) => void
  }
  gitShimMod.writeGitShim(shimDir, 'deadbeef')
  const scopedShim = readFileSync(path.join(shimDir, 'git'), 'utf8')
  assert.match(scopedShim, /vowen_git_checkout_sha/)

  const parserMod = (await import(pathToFileURL(parserPath).href)) as {
    getWorkflowTemplate: (filename: string) => Promise<{ filePath: string }>
    parseWorkflowSteps: (
      filePath: string,
      taskName: string,
      secrets: Record<string, string>,
    ) => Promise<Array<Record<string, unknown>>>
  }
  const tpl = await parserMod.getWorkflowTemplate(workflowFile)
  assert.equal(tpl.filePath, workflowFile)

  const steps = await parserMod.parseWorkflowSteps(workflowFile, 'build', {
    GITHUB_TOKEN: 'ghs_test_token_1234',
    MY_SECRET: 'super-secret-value',
  })
  assert.equal(steps.length, 1)
  assert.equal(steps[0]!['VowenSecretMaskingRequired'], true)
  assert.equal(steps[0]!['token'], 'ghs_test_token_1234')
  assert.equal(
    (steps[0]!['Env'] as Record<string, unknown>)['ACTIONS_CACHE_MODE'],
    'read',
  )

  const genMod = (await import(pathToFileURL(generatorsPath).href)) as {
    createJobResponse: (req: unknown, payload: unknown) => { Body: string }
  }
  const jobResponse = genMod.createJobResponse({}, { steps })
  const parsedBody = JSON.parse(jobResponse.Body) as {
    Variables: Record<string, { Value: string; IsSecret?: boolean }>
    MaskHints: Array<{ Value: string }>
  }
  assert.equal(
    parsedBody.Variables['system.github.token']!.Value,
    'ghs_test_token_1234',
  )
  assert.ok(parsedBody.MaskHints.length > 0)

  const runMod = (await import(pathToFileURL(runCommandPath).href)) as {
    createRunContext: (sha: string) => Array<{ server_url?: string }>
  }
  const ctx = runMod.createRunContext('abc123')
  assert.equal(ctx[0]!.server_url, 'https://github.com')

  const passthroughMod = (await import(
    pathToFileURL(passthroughPath).href
  )) as {
    passthroughValue: number
  }
  assert.equal(passthroughMod.passthroughValue, 42)
})

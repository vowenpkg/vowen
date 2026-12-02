import { readFileSync, realpathSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { REPO_ROOT } from '../../paths.mts'
import {
  adaptLocalCiRunCommandSource,
  adaptLocalCiWorkflowParserSource,
  extendLocalCiWorkflowSchema,
} from './workflow-adapter.mts'
import { validateLocalCiGitShimModule } from './git/shim.mts'
import { validateLocalCiJobGenerator } from './secrets.mts'

const require = createRequire(path.join(REPO_ROOT, 'package.json'))
const launcher = require.resolve('run-local-ci/native-launcher')
const runnerRoot = path.dirname(launcher)
const runnerRequire = createRequire(launcher)
const dtuRoot = path.dirname(
  runnerRequire.resolve('dtu-github-actions/ephemeral'),
)
const jobGeneratorUrl = pathToFileURL(
  path.join(dtuRoot, 'server/routes/actions/generators.js'),
).href
const secretsAdapterUrl = new URL('./secrets.mts', import.meta.url).href
const parserUrl = pathToFileURL(
  path.join(runnerRoot, 'workflow/workflow-parser.js'),
).href
const runCommandUrl = pathToFileURL(
  path.join(runnerRoot, 'commands/run.js'),
).href
const containerConfigUrl = pathToFileURL(
  path.join(runnerRoot, 'docker/container-config.js'),
).href
const gitShimUrl = pathToFileURL(
  path.join(runnerRoot, 'runner/git-shim.js'),
).href
const gitShimAdapterUrl = new URL('./git/shim.mts', import.meta.url).href
const schemaUrl = pathToFileURL(
  realpathSync(
    path.resolve(
      runnerRoot,
      '../../@actions/workflow-parser/dist/workflow-v1.0.min.json',
    ),
  ),
).href
const adapterUrl = new URL('./workflow-adapter.mts', import.meta.url).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === jobGeneratorUrl) {
      validateLocalCiJobGenerator(readFileSync(new URL(url), 'utf8'))
      const originalUrl = `${jobGeneratorUrl}?vowen-original`
      return {
        __proto__: null,
        format: 'module',
        shortCircuit: true,
        source: [
          `export * from ${JSON.stringify(originalUrl)}`,
          `import * as original from ${JSON.stringify(originalUrl)}`,
          `import { localCiSecretMasker } from ${JSON.stringify(secretsAdapterUrl)}`,
          'export function createJobResponse(...args) {',
          '  return localCiSecretMasker.maskLocalCiJobResponse(args[1], original.createJobResponse(...args))',
          '}',
        ].join('\n'),
      }
    }
    if (url === gitShimUrl) {
      validateLocalCiGitShimModule(readFileSync(new URL(url), 'utf8'))
      const originalUrl = `${gitShimUrl}?vowen-original`
      return {
        __proto__: null,
        format: 'module',
        shortCircuit: true,
        source: [
          `export * from ${JSON.stringify(originalUrl)}`,
          `import * as original from ${JSON.stringify(originalUrl)}`,
          `import { scopeLocalCiGitShimFile } from ${JSON.stringify(gitShimAdapterUrl)}`,
          'export function writeGitShim(directory, sha) {',
          '  original.writeGitShim(directory, sha)',
          '  scopeLocalCiGitShimFile(directory)',
          '}',
        ].join('\n'),
      }
    }
    if (url === containerConfigUrl) {
      const originalUrl = `${containerConfigUrl}?vowen-original`
      return {
        __proto__: null,
        format: 'module',
        shortCircuit: true,
        source: [
          `export * from ${JSON.stringify(originalUrl)}`,
          `import * as original from ${JSON.stringify(originalUrl)}`,
          `import { adaptLocalCiContainerEnvironment } from ${JSON.stringify(adapterUrl)}`,
          'export function buildContainerEnv(options) {',
          '  return adaptLocalCiContainerEnvironment(original.buildContainerEnv(options))',
          '}',
        ].join('\n'),
      }
    }
    if (url === schemaUrl) {
      return {
        __proto__: null,
        format: 'module',
        shortCircuit: true,
        source: `export default ${extendLocalCiWorkflowSchema(readFileSync(new URL(url), 'utf8'))}`,
      }
    }
    if (url === runCommandUrl) {
      const source = readFileSync(new URL(url), 'utf8')
      return {
        __proto__: null,
        format: 'module',
        shortCircuit: true,
        source: [
          `import { resolveLocalCiJobOutputs } from ${JSON.stringify(adapterUrl)}`,
          adaptLocalCiRunCommandSource(source),
        ].join('\n'),
      }
    }
    if (url === parserUrl) {
      return {
        __proto__: null,
        format: 'module',
        shortCircuit: true,
        source: [
          `import { adaptLocalCiWorkflowSteps, readLocalCiWorkflowSource } from ${JSON.stringify(adapterUrl)}`,
          `import { localCiSecretMasker } from ${JSON.stringify(secretsAdapterUrl)}`,
          adaptLocalCiWorkflowParserSource(readFileSync(new URL(url), 'utf8')),
          'export async function getWorkflowTemplate(filename) {',
          '  readLocalCiWorkflowSource(filename)',
          '  return getWorkflowTemplateOriginal(filename)',
          '}',
          'export async function parseWorkflowSteps(...args) {',
          '  const source = readLocalCiWorkflowSource(args[0])',
          '  const parseArgs = [...args]',
          '  parseArgs[7] = { ...(args[7] ?? {}), token: args[2]?.GITHUB_TOKEN ?? "" }',
          '  const steps = adaptLocalCiWorkflowSteps(source, args[1], await parseWorkflowStepsOriginal(...parseArgs))',
          '  return localCiSecretMasker.captureLocalCiSecrets(steps, args[2])',
          '}',
        ].join('\n'),
      }
    }
    return nextLoad(url, context)
  },
})

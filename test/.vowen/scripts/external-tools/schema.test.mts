import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as SchemaModule from '../../../../.vowen/scripts/external-tools/schema.mts'

const REAL_REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCHEMA_SCRIPT_PATH = path.join(
  REAL_REPO_ROOT,
  '.vowen/scripts/external-tools/schema.mts',
)
const SCHEMA_SCRIPT_URL = pathToFileURL(SCHEMA_SCRIPT_PATH).href
const PATHS_URL = pathToFileURL(
  path.join(REAL_REPO_ROOT, '.vowen/scripts/paths.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(REAL_REPO_ROOT, '.vowen/scripts/process/script-output.mts'),
).href

const MOCK_KEY = Symbol.for('vowen.test.externalToolsSchemaMocks')

interface SchemaMockState {
  tempRepoRoot: string
  successes: string[]
  fails: string[]
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: unknown
  }>
}

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-schema-test-'))
const tempSchemaFile = path.join(
  tempRepoRoot,
  'template',
  'base',
  'universal',
  'scripts',
  'vowen',
  'build',
  'infra',
  'lib',
  'external-tools-schema.json',
)
mkdirSync(path.dirname(tempSchemaFile), { recursive: true })

const mockState: SchemaMockState = {
  tempRepoRoot,
  successes: [],
  fails: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

test.after(() => {
  rmSync(tempRepoRoot, { recursive: true, force: true })
})

const VIRTUAL_PATHS_URL = 'vowen-test://schema-paths-proxy.mjs'
const VIRTUAL_CHILD_PROCESS_URL = 'vowen-test://schema-child-process-proxy.mjs'
const VIRTUAL_SCRIPT_OUTPUT_URL = 'vowen-test://schema-script-output-proxy.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCHEMA_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { url: VIRTUAL_PATHS_URL, shortCircuit: true }
      }
      if (specifier === 'node:child_process') {
        return { url: VIRTUAL_CHILD_PROCESS_URL, shortCircuit: true }
      }
      if (specifier === '../process/script-output.mts') {
        return { url: VIRTUAL_SCRIPT_OUTPUT_URL, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === VIRTUAL_PATHS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PATHS_URL)};
          const state = globalThis[Symbol.for('vowen.test.externalToolsSchemaMocks')];
          export const REPO_ROOT = state.tempRepoRoot;
        `,
      }
    }
    if (url === VIRTUAL_CHILD_PROCESS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsSchemaMocks')];
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options });
            return { status: 0, stdout: '', stderr: '' };
          }
        `,
      }
    }
    if (url === VIRTUAL_SCRIPT_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(SCRIPT_OUTPUT_URL)};
          const state = globalThis[Symbol.for('vowen.test.externalToolsSchemaMocks')];
          const logger = {
            info() {},
            log() {},
            warn() {},
            error(msg) { state.fails.push(String(msg)); },
            fail(msg) { state.fails.push(String(msg)); },
            success(msg) { state.successes.push(String(msg)); },
          };
          export function getScriptLogger() {
            return logger;
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const schemaMod = (await import(SCHEMA_SCRIPT_URL)) as typeof SchemaModule

function resetMocks(t: test.TestContext): void {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode
  mockState.successes.length = 0
  mockState.fails.length = 0
  mockState.spawnCalls.length = 0
  process.exitCode = undefined
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    rmSync(tempSchemaFile, { force: true })
  })
}

test('buildExternalToolsSchema and serializeSchema produce valid JSON Schema', () => {
  const schema = schemaMod.buildExternalToolsSchema()
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.equal(schema.$id, schemaMod.SCHEMA_ID)
  assert.equal(schema.title, 'Vowen external-tools data file')
  assert.equal(typeof schema.description, 'string')
  assert.equal(schema.type, 'object')

  const serialized = schemaMod.serializeSchema(schema)
  assert.ok(serialized.endsWith('\n'))
  assert.deepEqual(JSON.parse(serialized), schema)
})

test('main writes schema and invokes oxfmt when --check is not passed', t => {
  resetMocks(t)
  process.argv = ['node', SCHEMA_SCRIPT_PATH]

  schemaMod.main()

  assert.equal(process.exitCode, undefined)
  assert.ok(existsSync(tempSchemaFile))
  const written = JSON.parse(readFileSync(tempSchemaFile, 'utf8')) as unknown
  assert.deepEqual(written, schemaMod.buildExternalToolsSchema())
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(
    mockState.spawnCalls[0]?.args[1],
    path.join(tempRepoRoot, '.config', 'vowen', 'oxfmtrc.json'),
  )
  assert.equal(mockState.spawnCalls[0]?.args[2], tempSchemaFile)
  assert.equal(mockState.successes.length, 1)
  assert.match(
    mockState.successes[0] ?? '',
    /Wrote .*external-tools-schema\.json\./,
  )
})

test('main --check passes when schema matches generated output', t => {
  resetMocks(t)
  writeFileSync(
    tempSchemaFile,
    schemaMod.serializeSchema(schemaMod.buildExternalToolsSchema()),
    'utf8',
  )
  process.argv = ['node', SCHEMA_SCRIPT_PATH, '--check']

  schemaMod.main()

  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.fails.length, 0)
  assert.equal(mockState.successes.length, 1)
  assert.match(mockState.successes[0] ?? '', /is current\./)
})

test('main --check fails with exit code 1 when schema file is missing or invalid JSON', t => {
  resetMocks(t)
  process.argv = ['node', SCHEMA_SCRIPT_PATH, '--check']

  schemaMod.main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.fails[0] ?? '', /cannot read\/parse/)

  mockState.fails.length = 0
  process.exitCode = undefined
  writeFileSync(tempSchemaFile, '{bad-json', 'utf8')

  schemaMod.main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.fails[0] ?? '', /cannot read\/parse/)
})

test('main --check fails with exit code 1 when schema has drifted', t => {
  resetMocks(t)
  writeFileSync(tempSchemaFile, JSON.stringify({ stale: true }), 'utf8')
  process.argv = ['node', SCHEMA_SCRIPT_PATH, '--check']

  schemaMod.main()

  assert.equal(process.exitCode, 1)
  assert.equal(mockState.fails.length, 1)
  assert.match(mockState.fails[0] ?? '', /is stale\./)
  assert.match(mockState.fails[0] ?? '', /Regenerate:/)
})

test('CLI entrypoint handles --describe and --check via subprocess with --import registerHooks', t => {
  const cliTempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-schema-cli-'))
  t.after(() => {
    rmSync(cliTempRoot, { recursive: true, force: true })
  })
  const cliSchemaFile = path.join(
    cliTempRoot,
    'template',
    'base',
    'universal',
    'scripts',
    'vowen',
    'build',
    'infra',
    'lib',
    'external-tools-schema.json',
  )
  mkdirSync(path.dirname(cliSchemaFile), { recursive: true })

  const preloadPath = path.join(cliTempRoot, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const schemaUrl = ${JSON.stringify(SCHEMA_SCRIPT_URL)}
const pathsUrl = ${JSON.stringify(PATHS_URL)}
const scriptOutputUrl = ${JSON.stringify(SCRIPT_OUTPUT_URL)}
const tempRootLiteral = ${JSON.stringify(cliTempRoot)}
const virtualPaths = 'vowen-test://cli-schema-paths.mjs'
const virtualCp = 'vowen-test://cli-schema-cp.mjs'
const virtualScriptOutput = 'vowen-test://cli-schema-script-output.mjs'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === schemaUrl) {
      if (specifier === '../paths.mts') {
        return { url: virtualPaths, shortCircuit: true }
      }
      if (specifier === 'node:child_process') {
        return { url: virtualCp, shortCircuit: true }
      }
      if (specifier === '../process/script-output.mts') {
        return { url: virtualScriptOutput, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === virtualPaths) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from \${JSON.stringify(pathsUrl)};
          export const REPO_ROOT = \${JSON.stringify(tempRootLiteral)};
        \`,
      }
    }
    if (url === virtualCp) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function spawnSync() { return { status: 0, stdout: "", stderr: "" }; }',
      }
    }
    if (url === virtualScriptOutput) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import * as real from \${JSON.stringify(scriptOutputUrl)};
          export * from \${JSON.stringify(scriptOutputUrl)};
          export function getScriptLogger(options) {
            const base = real.getScriptLogger(options);
            return {
              ...base,
              success(msg) { base.info(msg); },
            };
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const preloadUrl = pathToFileURL(preloadPath).href

  const describeResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, SCHEMA_SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /generate the canonical external-tools JSON Schema/,
  )

  const writeResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, SCHEMA_SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(writeResult.status, 0, writeResult.stderr)
  assert.ok(existsSync(cliSchemaFile))

  const checkResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, SCHEMA_SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(checkResult.status, 0, checkResult.stderr)
  assert.match(checkResult.stdout, /is current\./)
})

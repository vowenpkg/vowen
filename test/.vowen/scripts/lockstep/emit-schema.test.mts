import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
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
import { pathToFileURL } from 'node:url'

import type * as EmitSchemaModule from '../../../../.vowen/scripts/lockstep/emit-schema.mts'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'lockstep-emit-schema-test-'),
)
const tempSchemaDir = path.join(tempRoot, '.config', 'vowen')
mkdirSync(tempSchemaDir, { recursive: true })
const tempSchemaPath = path.join(tempSchemaDir, 'lockstep.schema.json')

const MOCK_KEY = Symbol.for('vowen.lockstep.emit-schema.test.mocks')
const mockState = {
  isWin32: false,
  spawnCalls: [] as SpawnCall[],
  successLogs: [] as string[],
  tempRoot,
  tempSchemaPath,
  writeCalls: [] as Array<{ data: string; filePath: string }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'lockstep/emit-schema.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const QUERY = '?emit-schema-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_PATHS_URL = `mock:lockstep-es-paths${QUERY}`
const MOCK_CHILD_URL = `mock:lockstep-es-child${QUERY}`
const MOCK_PLATFORM_URL = `mock:lockstep-es-platform${QUERY}`
const MOCK_OUTPUT_URL = `mock:lockstep-es-output${QUERY}`
const MOCK_MIRROR_LOCK_URL = `mock:lockstep-es-mirror-lock${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_PATHS_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.emit-schema.test.mocks')]
export * from '${scriptUrl('paths.mts')}'
export const REPO_ROOT = state.tempRoot
export const LOCKSTEP_SCHEMA = state.tempSchemaPath
`,
  ],
  [
    MOCK_CHILD_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.emit-schema.test.mocks')]
export * from '${scriptUrl('process/child-process.mts')}'
export async function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return { code: 0, signal: null, stdout: '', stderr: '', process: {} }
}
`,
  ],
  [
    MOCK_PLATFORM_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.emit-schema.test.mocks')]
export * from '${scriptUrl('constants/platform.mts')}'
export function isWin32() {
  return state.isWin32
}
`,
  ],
  [
    MOCK_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.emit-schema.test.mocks')]
export * from '${scriptUrl('process/script-output.mts')}'
export function getScriptLogger() {
  return {
    error: () => {},
    fail: () => {},
    info: () => {},
    log: () => {},
    success: message => state.successLogs.push(String(message)),
    warn: () => {},
  }
}
`,
  ],
  [
    MOCK_MIRROR_LOCK_URL,
    `
import { writeFileSync } from 'node:fs'
const state = globalThis[Symbol.for('vowen.lockstep.emit-schema.test.mocks')]
export * from '${scriptUrl('fs/mirror-lock.mts')}'
export function writeThroughMirrorLock(filePath, data) {
  state.writeCalls.push({ filePath, data: String(data) })
  writeFileSync(filePath, data, 'utf8')
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_PATHS_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_CHILD_URL }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: MOCK_PLATFORM_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_OUTPUT_URL }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: MOCK_MIRROR_LOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const emitSchema = (await import(SCRIPT_URL)) as typeof EmitSchemaModule

function resetState(): void {
  mockState.isWin32 = false
  mockState.spawnCalls = []
  mockState.successLogs = []
  mockState.writeCalls = []
}

test('buildLockstepSchemaDocument layers draft-2020-12 metadata onto TypeBox schema', () => {
  const doc = emitSchema.buildLockstepSchemaDocument()
  assert.equal(doc['$schema'], 'https://json-schema.org/draft/2020-12/schema')
  assert.equal(
    doc['$id'],
    'https://github.com/example-org/lockstep.schema.json',
  )
  assert.equal(doc['title'], 'lockstep manifest')
  assert.equal(doc['type'], 'object')
  assert.ok(typeof doc['properties'] === 'object' && doc['properties'] !== null)
})

test('SCRIPT_META describes emit-schema', () => {
  assert.equal(emitSchema.SCRIPT_META.json, 'result')
  assert.match(emitSchema.SCRIPT_META.describe, /lockstep\.schema\.json/)
  assert.match(emitSchema.SCRIPT_META.help, /lockstep:emit-schema/)
})

test('main writes schema JSON, spawns format wrapper, and logs success', async () => {
  resetState()
  mockState.isWin32 = true

  await emitSchema.main()

  assert.equal(mockState.writeCalls.length, 1)
  assert.equal(mockState.writeCalls[0]?.filePath, tempSchemaPath)
  assert.equal(mockState.writeCalls[0]?.data.endsWith('\n'), true)
  const written = JSON.parse(readFileSync(tempSchemaPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal(
    written['$schema'],
    'https://json-schema.org/draft/2020-12/schema',
  )

  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'run',
    'format',
    tempSchemaPath,
  ])
  assert.equal(mockState.spawnCalls[0]?.options['cwd'], tempRoot)
  assert.equal(mockState.spawnCalls[0]?.options['shell'], true)

  assert.deepEqual(mockState.successLogs, [
    'wrote .config/vowen/lockstep.schema.json',
  ])
})

test('CLI entrypoint handles --describe, --help, and isolated --import execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-emit-schema-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'emit-schema.mts')
  assert.match(manifest.description, /lockstep\.schema\.json/)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run lockstep:emit-schema/)

  const outSchema = path.join(dir, 'lockstep.schema.json')
  const pathsMockPath = path.join(dir, 'paths-mock.mjs')
  const childMockPath = path.join(dir, 'child-mock.mjs')
  const outputMockPath = path.join(dir, 'output-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMockPath,
    `export * from ${JSON.stringify(scriptUrl('paths.mts'))}
export const REPO_ROOT = ${JSON.stringify(dir)}
export const LOCKSTEP_SCHEMA = ${JSON.stringify(outSchema)}
`,
  )
  writeFileSync(
    childMockPath,
    `export * from ${JSON.stringify(scriptUrl('process/child-process.mts'))}
export async function spawn() {
  return { code: 0, signal: null, stdout: '', stderr: '', process: {} }
}
`,
  )
  writeFileSync(
    outputMockPath,
    `export * from ${JSON.stringify(scriptUrl('process/script-output.mts'))}
export function getScriptLogger() {
  return {
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMockPath).href)} }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMockPath).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  assert.match(cliRun.stdout, /wrote lockstep\.schema\.json/)
})

test.after(() => {
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

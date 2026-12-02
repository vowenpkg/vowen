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

import type * as EmitMirrorGlobsModule from '../../../../.vowen/scripts/lockstep/emit-mirror-globs.mts'

interface LoggerCalls {
  log: string[]
  success: string[]
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'lockstep-emit-mirror-globs-test-'),
)
const tempConfigVowenDir = path.join(tempRoot, '.config', 'vowen')
const tempPrettierignore = path.join(tempConfigVowenDir, '.prettierignore')
const tempManifestPath = path.join(tempRoot, 'lockstep.json')

const MOCK_KEY = Symbol.for('vowen.lockstep.emit-mirror-globs.test.mocks')
const mockState = {
  loggerCalls: { log: [], success: [] } as LoggerCalls,
  tempConfigVowenDir,
  tempRoot,
  writeCalls: [] as Array<{ data: string; filePath: string }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = path.join(SCRIPTS_DIR, 'lockstep/emit-mirror-globs.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const QUERY = '?emit-mirror-globs-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_PATHS_URL = `mock:lockstep-emg-paths${QUERY}`
const MOCK_OUTPUT_URL = `mock:lockstep-emg-output${QUERY}`
const MOCK_MIRROR_LOCK_URL = `mock:lockstep-emg-mirror-lock${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_PATHS_URL,
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.lockstep.emit-mirror-globs.test.mocks')]
export * from '${scriptUrl('paths.mts')}'
export const REPO_ROOT = state.tempRoot
export const CONFIG_VOWEN_DIR = state.tempConfigVowenDir
export const lockstepManifestCandidates = real.lockstepManifestCandidates
`,
  ],
  [
    MOCK_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.emit-mirror-globs.test.mocks')]
export * from '${scriptUrl('process/script-output.mts')}'
export function getScriptLogger() {
  return {
    error: () => {},
    fail: () => {},
    info: () => {},
    log: message => state.loggerCalls.log.push(String(message)),
    success: message => state.loggerCalls.success.push(String(message)),
    warn: () => {},
  }
}
`,
  ],
  [
    MOCK_MIRROR_LOCK_URL,
    `
import { writeFileSync } from 'node:fs'
const state = globalThis[Symbol.for('vowen.lockstep.emit-mirror-globs.test.mocks')]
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

const emitMirrorGlobs = (await import(
  SCRIPT_URL
)) as typeof EmitMirrorGlobsModule

function resetState(): void {
  mockState.loggerCalls = { log: [], success: [] }
  mockState.writeCalls = []
}

const SHA_A = 'a'.repeat(40)

function writeManifestWithMirrors(locals: string[]): void {
  writeFileSync(
    tempManifestPath,
    JSON.stringify({
      rows: locals.map((local, idx) => ({
        deviations: ['verbatim mirror'],
        forked_at_sha: SHA_A,
        id: `mirror-${idx}`,
        kind: 'file-fork',
        local,
        mirror: true,
        upstream: 'u',
        upstream_path: `src/${idx}.mts`,
      })),
      upstreams: {
        u: { repo: 'https://github.com/org/u', submodule: 'upstream/u' },
      },
    }),
  )
}

test('SCRIPT_META describes emit-mirror-globs', () => {
  assert.equal(emitMirrorGlobs.SCRIPT_META.json, 'result')
  assert.match(emitMirrorGlobs.SCRIPT_META.describe, /lockstep-mirrors/)
  assert.match(emitMirrorGlobs.SCRIPT_META.help, /lockstep:emit-mirror-globs/)
})

test('main returns early when .prettierignore does not exist', () => {
  resetState()
  rmSync(tempConfigVowenDir, { force: true, recursive: true })
  emitMirrorGlobs.main()
  assert.equal(mockState.writeCalls.length, 0)
  assert.equal(mockState.loggerCalls.log.length, 0)
  assert.equal(mockState.loggerCalls.success.length, 0)
})

test('main writes updated block for 1 and 2 mirrors and logs when already current', () => {
  resetState()
  mkdirSync(tempConfigVowenDir, { recursive: true })

  // 1 mirror: singular "glob" when writing, singular "entry" when current.
  writeManifestWithMirrors(['conformance/shims/one.mts'])
  writeFileSync(tempPrettierignore, 'dist/\n', 'utf8')
  emitMirrorGlobs.main()
  assert.equal(mockState.writeCalls.length, 1)
  assert.equal(
    mockState.loggerCalls.success[0],
    'wrote 1 lockstep-mirror glob to .config/vowen/.prettierignore',
  )
  assert.match(
    readFileSync(tempPrettierignore, 'utf8'),
    /\*\*\/conformance\/shims\/one\.mts/u,
  )

  resetState()
  emitMirrorGlobs.main()
  assert.equal(mockState.writeCalls.length, 0)
  assert.equal(
    mockState.loggerCalls.log[0],
    '.config/vowen/.prettierignore lockstep-mirrors block already current (1 entry).',
  )

  // 2 mirrors: plural "globs" when writing, plural "entries" when current.
  resetState()
  writeManifestWithMirrors([
    'conformance/shims/one.mts',
    'conformance/shims/two.mts',
  ])
  emitMirrorGlobs.main()
  assert.equal(mockState.writeCalls.length, 1)
  assert.equal(
    mockState.loggerCalls.success[0],
    'wrote 2 lockstep-mirror globs to .config/vowen/.prettierignore',
  )

  resetState()
  emitMirrorGlobs.main()
  assert.equal(mockState.writeCalls.length, 0)
  assert.equal(
    mockState.loggerCalls.log[0],
    '.config/vowen/.prettierignore lockstep-mirrors block already current (2 entries).',
  )
})

test('CLI entrypoint handles --describe, --help, and isolated --import runs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-emit-mirror-cli-'))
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
  assert.equal(manifest.name, 'emit-mirror-globs.mts')
  assert.match(manifest.description, /lockstep-mirrors/)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run lockstep:emit-mirror-globs/)

  const preloadPath = path.join(dir, 'preload.mjs')
  const pathsMockPath = path.join(dir, 'paths-mock.mjs')
  const configDir = path.join(dir, '.config', 'vowen')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(path.join(configDir, '.prettierignore'), 'dist/\n', 'utf8')
  writeFileSync(path.join(dir, 'lockstep.json'), JSON.stringify({ rows: [] }))

  writeFileSync(
    pathsMockPath,
    `import path from 'node:path'
export * from ${JSON.stringify(scriptUrl('paths.mts'))}
export const REPO_ROOT = ${JSON.stringify(dir)}
export const CONFIG_VOWEN_DIR = ${JSON.stringify(configDir)}
`,
  )
  const outputMockPath = path.join(dir, 'output-mock.mjs')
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
  assert.match(cliRun.stdout, /wrote 0 lockstep-mirror globs/)
})

test.after(() => {
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

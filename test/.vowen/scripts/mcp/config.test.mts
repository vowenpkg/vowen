import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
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

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ConfigMockState {
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta | undefined }>
  stdout: string[]
  syncRepoRoot: () => void
}

const MOCK_KEY = Symbol.for('vowen.test.mcpConfigMocks')
const REPO_ROOT_PATH = path.resolve(import.meta.dirname, '../../../..')
const SCRIPTS_DIR = path.join(REPO_ROOT_PATH, '.vowen/scripts')
const TARGET_PATH = path.join(SCRIPTS_DIR, 'mcp/config.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href

const mockState: ConfigMockState = {
  isMain: true,
  repoRoot: REPO_ROOT_PATH,
  runMainCalls: [],
  stdout: [],
  syncRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mcp-config-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mcp-config-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mcp-config-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mcp-config-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mcp-config-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.mcpConfigMocks')].isMain
          }
        `,
      }
    }
    if (url === 'mock:mcp-config-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.mcpConfigMocks')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:mcp-config-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPaths from ${JSON.stringify(PATHS_URL)}
          const s = globalThis[Symbol.for('vowen.test.mcpConfigMocks')]
          export let REPO_ROOT = s.repoRoot
          s.syncRepoRoot = () => {
            REPO_ROOT = s.repoRoot
          }
          export const VOWEN_DIR = realPaths.VOWEN_DIR
        `,
      }
    }
    if (url === 'mock:mcp-config-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.mcpConfigMocks')]
          export function writeScriptStdout(text) {
            s.stdout.push(text)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const configMod = await import('../../../../.vowen/scripts/mcp/config.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const SAMPLE_MCP_JSON = JSON.stringify(
  {
    mcpServers: {
      'vowen-linear': {
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
      },
      'local-tool': {
        command: 'node',
        args: ['tool.mjs'],
        env: { FOO: 'bar' },
      },
    },
  },
  undefined,
  2,
)

test('CODEX_ADAPTERS and readCanonicalMcpConfig expose adapters and parse canonical .mcp.json', t => {
  const dir = createTempDir(t)
  writeFileSync(path.join(dir, '.mcp.json'), SAMPLE_MCP_JSON, 'utf8')

  assert.deepEqual(configMod.CODEX_ADAPTER_PATHS, [
    '.codex/config.toml',
    '.codex/hooks.json',
  ])
  assert.equal(configMod.CODEX_ADAPTERS.length, 2)

  const servers = configMod.readCanonicalMcpConfig(dir)
  assert.equal(servers['vowen-linear']?.kind, 'http')
  assert.equal(servers['local-tool']?.kind, 'stdio')
})

test('writeCodexAdapters and writeCodexHookConfig write, skip unchanged, and overwrite changed files', t => {
  const dir = createTempDir(t)
  writeFileSync(path.join(dir, '.mcp.json'), SAMPLE_MCP_JSON, 'utf8')
  const servers = configMod.readCanonicalMcpConfig(dir)

  configMod.writeCodexAdapters(dir, servers)
  const configTomlPath = path.join(dir, '.codex/config.toml')
  const hooksJsonPath = path.join(dir, '.codex/hooks.json')
  assert.ok(existsSync(configTomlPath))
  assert.ok(existsSync(hooksJsonPath))

  const expectedToml = readFileSync(configTomlPath, 'utf8')
  const expectedHooks = readFileSync(hooksJsonPath, 'utf8')

  // Lock read-only; unchanged second call returns early without failing
  chmodSync(configTomlPath, 0o444)
  t.after(() => {
    if (existsSync(configTomlPath)) {
      chmodSync(configTomlPath, 0o644)
    }
  })
  configMod.writeCodexAdapters(dir, servers)
  assert.equal(readFileSync(configTomlPath, 'utf8'), expectedToml)

  // Modify locked file and regenerate -> writeThroughMirrorLock lifts lock & updates
  chmodSync(configTomlPath, 0o644)
  writeFileSync(configTomlPath, '# stale\n', 'utf8')
  chmodSync(configTomlPath, 0o444)
  configMod.writeCodexAdapters(dir, servers)
  assert.equal(readFileSync(configTomlPath, 'utf8'), expectedToml)

  // writeCodexHookConfig writes .codex/hooks.json directly
  writeFileSync(hooksJsonPath, '{}\n', 'utf8')
  configMod.writeCodexHookConfig(dir)
  assert.equal(readFileSync(hooksJsonPath, 'utf8'), expectedHooks)
})

test('writeMcpClientConfigs writes adapters, preserves non-mcp opencode.json keys, and validates existing opencode.json', t => {
  const dir = createTempDir(t)
  writeFileSync(path.join(dir, '.mcp.json'), SAMPLE_MCP_JSON, 'utf8')

  // Initial generation without existing opencode.json
  configMod.writeMcpClientConfigs(dir)
  const openCodePath = path.join(dir, 'opencode.json')
  assert.ok(existsSync(openCodePath))
  const firstOpenCode = readFileSync(openCodePath, 'utf8')
  assert.match(firstOpenCode, /"vowen-linear"/u)
  assert.match(firstOpenCode, /"local-tool"/u)

  // Existing opencode.json with extra fields and valid mcp object
  writeFileSync(
    openCodePath,
    JSON.stringify({ theme: 'solarized', mcp: { old: {} } }),
    'utf8',
  )
  configMod.writeMcpClientConfigs(dir)
  const merged = JSON.parse(readFileSync(openCodePath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal(merged['theme'], 'solarized')
  assert.ok(
    typeof merged['mcp'] === 'object' &&
      merged['mcp'] !== null &&
      'servers' in merged['mcp'],
  )

  // Non-object opencode.json throws TypeError
  writeFileSync(openCodePath, '[]', 'utf8')
  assert.throws(
    () => configMod.writeMcpClientConfigs(dir),
    new TypeError(
      'Cannot update opencode.json: expected an object. Fix the existing config before regenerating MCP servers.',
    ),
  )

  // Non-object mcp member throws TypeError
  writeFileSync(openCodePath, JSON.stringify({ mcp: 'bad' }), 'utf8')
  assert.throws(
    () => configMod.writeMcpClientConfigs(dir),
    new TypeError(
      `OpenCode MCP settings are invalid. Where: ${openCodePath}. Saw: a non-object mcp member; wanted an object. Fix: replace mcp with an object before regenerating MCP servers.`,
    ),
  )
})

test('entrypoint registers runMain and main() generates configs for REPO_ROOT and writes stdout', t => {
  const dir = createTempDir(t)
  writeFileSync(path.join(dir, '.mcp.json'), SAMPLE_MCP_JSON, 'utf8')

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta?.json, 'result')
  assert.match(
    entry.meta?.describe ?? '',
    /regenerates the Codex and OpenCode/u,
  )
  assert.match(entry.meta?.help ?? '', /gen:mcp:config/u)

  mockState.repoRoot = dir
  mockState.syncRepoRoot()
  mockState.stdout = []
  entry.fn()
  assert.ok(existsSync(path.join(dir, '.codex/config.toml')))
  assert.ok(existsSync(path.join(dir, '.codex/hooks.json')))
  assert.ok(existsSync(path.join(dir, 'opencode.json')))
  assert.deepEqual(mockState.stdout, [
    'Generated .codex/config.toml and opencode.json.\n',
  ])
})

test('CLI execution with --import registerHooks writes configs into isolated temp repo', t => {
  const dir = createTempDir(t)
  writeFileSync(path.join(dir, '.mcp.json'), SAMPLE_MCP_JSON, 'utf8')

  const hookFile = path.join(dir, 'hook.mjs')
  writeFileSync(
    hookFile,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = ${JSON.stringify(TARGET_URL)}
const pathsUrl = ${JSON.stringify(PATHS_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-paths' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import * as realPaths from \${JSON.stringify(pathsUrl)}
          export const REPO_ROOT = ${JSON.stringify(dir)}
          export const VOWEN_DIR = realPaths.VOWEN_DIR
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(hookFile).href, TARGET_PATH, '--describe'],
    { cwd: REPO_ROOT_PATH, encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  assert.match(describeResult.stdout, /regenerates the Codex and OpenCode/u)

  const runResult = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(hookFile).href, TARGET_PATH],
    { cwd: REPO_ROOT_PATH, encoding: 'utf8' },
  )
  assert.equal(runResult.status, 0)
  assert.equal(
    runResult.stdout,
    'Generated .codex/config.toml and opencode.json.\n',
  )
  assert.ok(existsSync(path.join(dir, '.codex/config.toml')))
  assert.ok(existsSync(path.join(dir, 'opencode.json')))
})

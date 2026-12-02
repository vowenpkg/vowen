import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  CODEX_ADAPTERS,
  parseCanonicalMcpConfig,
  renderOpenCodeMcpConfig,
} from '../../../../.vowen/scripts/mcp/config.mts'
import { MCP_RECOMMENDATIONS } from '../../../../.vowen/scripts/mcp/recommendations.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface McpConfigsMockState {
  debugs: Array<[string, string]>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.mcpClientConfigsAreCurrent')
const state: McpConfigsMockState = {
  debugs: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/mcp-client-configs-are-current.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mcp-configs-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:mcp-configs-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mcp-configs-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mcp-configs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mcp-configs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mcp-configs-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.mcpClientConfigsAreCurrent')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:mcp-configs-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.mcpClientConfigsAreCurrent')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:mcp-configs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.mcpClientConfigsAreCurrent')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:mcp-configs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.mcpClientConfigsAreCurrent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:mcp-configs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.mcpClientConfigsAreCurrent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findMcpClientConfigIssues, main } =
  await import('../../../../.vowen/scripts/check/mcp-client-configs-are-current.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-configs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function buildCanonicalMcpJson(): string {
  const mcpServers: Record<string, unknown> = {}
  for (const rec of MCP_RECOMMENDATIONS) {
    for (const serverName of rec.serverNames) {
      mcpServers[serverName] = {
        args: ['.vowen/scripts/mcp/run.mts'],
        command: 'node',
      }
    }
  }
  return JSON.stringify({ mcpServers }, null, 2)
}

describe('mcp-client-configs-are-current', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.fails = []
    process.exitCode = originalExitCode
  })

  it('reports missing or invalid .mcp.json and missing recommended servers', t => {
    const root = makeTempDir(t)

    assert.deepEqual(findMcpClientConfigIssues(root), ['.mcp.json is missing.'])

    writeFile(path.join(root, '.mcp.json'), '{not-json')
    const invalidIssues = findMcpClientConfigIssues(root)
    assert.equal(invalidIssues.length, 1)
    assert.match(invalidIssues[0]!, /^\.mcp\.json is invalid: /)

    writeFile(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: {} }))
    const missingServerIssues = findMcpClientConfigIssues(root)
    assert.ok(missingServerIssues.length > 0)
    assert.ok(
      missingServerIssues.every(issue =>
        issue.endsWith(
          'is recommended by Vowen MCP but missing from .mcp.json.',
        ),
      ),
    )
  })

  it('accepts absent or matching generated configs and flags drifted Codex and OpenCode configs', t => {
    const root = makeTempDir(t)
    const canonicalJson = buildCanonicalMcpJson()
    writeFile(path.join(root, '.mcp.json'), canonicalJson)
    const servers = parseCanonicalMcpConfig(canonicalJson)

    // Absent generated files are fine
    assert.deepEqual(findMcpClientConfigIssues(root), [])

    // Matching Codex and OpenCode files (including extra top-level property in opencode.json)
    for (const adapter of CODEX_ADAPTERS) {
      writeFile(path.join(root, adapter.path), adapter.render(servers))
    }
    const renderedOpenCode = JSON.parse(renderOpenCodeMcpConfig(servers)) as {
      $schema: string
      mcp: unknown
    }
    writeFile(
      path.join(root, 'opencode.json'),
      JSON.stringify({ ...renderedOpenCode, customSetting: true }, null, 2),
    )
    assert.deepEqual(findMcpClientConfigIssues(root), [])

    // Drift Codex adapters and OpenCode JSON
    for (const adapter of CODEX_ADAPTERS) {
      writeFile(path.join(root, adapter.path), '# drifted\n')
    }
    writeFile(
      path.join(root, 'opencode.json'),
      JSON.stringify({ mcp: { servers: {} } }),
    )
    assert.deepEqual(findMcpClientConfigIssues(root), [
      ...CODEX_ADAPTERS.map(
        adapter => `${adapter.path} is drifted from .mcp.json.`,
      ),
      'opencode.json is drifted from .mcp.json.',
    ])

    // Malformed opencode.json is also treated as drift
    for (const adapter of CODEX_ADAPTERS) {
      writeFile(path.join(root, adapter.path), adapter.render(servers))
    }
    writeFile(path.join(root, 'opencode.json'), '{malformed')
    assert.deepEqual(findMcpClientConfigIssues(root), [
      'opencode.json is drifted from .mcp.json.',
    ])
  })

  it('runs main() across clean and failing states', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    // Failing run (missing .mcp.json)
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /generated MCP client config drift:/)
    assert.match(state.fails[0]!, /\.mcp\.json is missing\./)

    // Clean run via runMain callback
    process.exitCode = originalExitCode
    writeFile(path.join(root, '.mcp.json'), buildCanonicalMcpJson())
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[mcp-client-configs-are-current] Codex and OpenCode configs match .mcp.json.',
      ],
    ])
  })
})

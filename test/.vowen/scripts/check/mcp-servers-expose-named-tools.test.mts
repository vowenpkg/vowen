import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  fails: string[]
  groupDepth: number
  logs: string[]
  readFileSyncImpl: typeof readFileSync
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setRepoRoot: (dir: string) => void
  statSyncImpl: typeof statSync
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-tools-suite-'))

const MOCK_KEY = Symbol.for('vowen.test.mcpServersExposeNamedTools')
const mockState: MockState = {
  fails: [],
  groupDepth: 0,
  logs: [],
  readFileSyncImpl: readFileSync,
  repoRoot: tmpRoot,
  runMainCalls: [],
  setRepoRoot: () => {},
  statSyncImpl: statSync,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/mcp-servers-expose-named-tools.mts',
  ),
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:mcp-tools-fs' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mcp-tools-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mcp-tools-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mcp-tools-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mcp-tools-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:mcp-tools-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpServersExposeNamedTools')]
          export function readFileSync(...args) {
            return state.readFileSyncImpl(...args)
          }
          export function statSync(...args) {
            return state.statSyncImpl(...args)
          }
        `,
      }
    }
    if (url === 'mock:mcp-tools-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpServersExposeNamedTools')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            state.repoRoot = dir
            REPO_ROOT = dir
          }
        `,
      }
    }
    if (url === 'mock:mcp-tools-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpServersExposeNamedTools')]
          export function getScriptLogger() {
            return {
              info: message => state.logs.push(String(message)),
              log: message => state.logs.push(String(message)),
              warn: message => state.fails.push(String(message)),
              error: message => state.fails.push(String(message)),
              fail: message => state.fails.push(String(message)),
              group: () => { state.groupDepth += 1 },
              groupEnd: () => { state.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:mcp-tools-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:mcp-tools-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpServersExposeNamedTools')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  FACADE_EXEMPTIONS,
  FACADE_NAMES,
  MIN_TOOLS,
  collectServerFiles,
  declaredToolNames,
  facadeVerdict,
  importedToolNames,
  isMcpServerSource,
  minimumServerTools,
  readToolDefinitionName,
  serverToolNames,
  sharedCatalogImport,
  usesSharedMcpHandler,
} =
  await import('../../../../.vowen/scripts/check/mcp-servers-expose-named-tools.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.fails = []
  mockState.groupDepth = 0
  mockState.logs = []
  mockState.readFileSyncImpl = readFileSync
  mockState.statSyncImpl = statSync
  mockState.setRepoRoot(tmpRoot)
})

function writeFixtureFile(root: string, rel: string, content: string): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

describe('mcp-servers-expose-named-tools', () => {
  it('minimumServerTools lowers the floor only for fallow/run.mts', () => {
    assert.equal(MIN_TOOLS, 3)
    assert.equal(minimumServerTools('.vowen/scripts/mcp/fallow/run.mts'), 2)
    assert.equal(
      minimumServerTools(
        'template/base/universal/.vowen/scripts/mcp/fallow/run.mts',
      ),
      2,
    )
    assert.equal(minimumServerTools('.vowen/scripts/mcp/other/run.mts'), 3)
  })

  it('isMcpServerSource detects setRequestHandler pairs and shared handlers via AST', () => {
    assert.equal(
      isMcpServerSource(`
        server.setRequestHandler('tools/list', () => {})
        server.setRequestHandler('tools/call', () => {})
      `),
      true,
    )
    assert.equal(
      isMcpServerSource(`
        server.setRequestHandler('tools/list', () => {})
        otherFn('tools/call')
        server.setRequestHandler(ListToolsSchema, () => {})
      `),
      false,
    )
    assert.equal(
      isMcpServerSource(`
        // server.setRequestHandler('tools/list', () => {})
        // server.setRequestHandler('tools/call', () => {})
        export const note = "tools/list tools/call"
      `),
      false,
    )
    assert.equal(
      isMcpServerSource(`
        import { tools } from './catalog.mts'
        createMcpRequestHandler(server, tools)
      `),
      true,
    )
    assert.equal(usesSharedMcpHandler('helper()'), false)
    assert.equal(
      usesSharedMcpHandler('createMcpRequestHandler(server, catalog)'),
      true,
    )
  })

  it('sharedCatalogImport resolves local relative catalog imports and ignores others', () => {
    assert.equal(
      sharedCatalogImport(`
        import 'side-effect'
        import '@scope/pkg'
        import { externalTools } from '@scope/pkg'
        import { localTools } from './catalog.mts'
        helperCall(x)
        createMcpRequestHandler(server, localTools)
      `),
      './catalog.mts',
    )
    assert.equal(
      sharedCatalogImport(`
        import { localTools } from './catalog.mts'
        createMcpRequestHandler(server)
      `),
      undefined,
    )
    assert.equal(
      sharedCatalogImport(`
        import { other } from './catalog.mts'
        createMcpRequestHandler(server, unknownBinding)
      `),
      undefined,
    )
  })

  it('readToolDefinitionName and declaredToolNames extract only valid MCP tool objects', () => {
    assert.equal(readToolDefinitionName([]), undefined)
    assert.equal(
      declaredToolNames(`
        const serverInfo = { name: 'my-server', version: '1.0.0' }
        const tools = [
          { ...baseTool, name: 'read_item', inputSchema: { type: 'object' } },
          { 'name': 'write_item', 'inputSchema': { type: 'object' } },
          { name: dynamicName, inputSchema: {} },
          { inputSchema: {} },
        ]
      `).join(','),
      'read_item,write_item',
    )
  })

  it('importedToolNames and serverToolNames resolve inline or imported catalogs safely', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-catalog-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFixtureFile(
      dir,
      'catalog.mts',
      `export const tools = [
        { name: 'alpha', inputSchema: {} },
        { name: 'beta', inputSchema: {} },
        { name: 'gamma', inputSchema: {} },
      ]\n`,
    )
    const serverPath = writeFixtureFile(
      dir,
      'server.mts',
      `import { tools } from './catalog.mts'
       createMcpRequestHandler(server, tools)\n`,
    )
    const missingImportSource = `import { tools } from './missing.mts'
      createMcpRequestHandler(server, tools)\n`

    assert.deepEqual(
      serverToolNames(serverPath, readFileSync(serverPath, 'utf8')),
      ['alpha', 'beta', 'gamma'],
    )
    assert.deepEqual(importedToolNames(serverPath, missingImportSource), [])
    assert.deepEqual(
      importedToolNames(serverPath, 'createMcpRequestHandler(server)'),
      [],
    )
    assert.deepEqual(
      serverToolNames(
        serverPath,
        `server.setRequestHandler('tools/list', () => {})
         server.setRequestHandler('tools/call', () => {})
         const t = [{ name: 'inline_one', inputSchema: {} }]`,
      ),
      ['inline_one'],
    )
  })

  it('facadeVerdict prioritizes facade names over low tool counts', () => {
    assert.equal(
      facadeVerdict(['discover', 'execute'], {
        facadeNames: FACADE_NAMES,
        minTools: 3,
      }),
      "exposes the facade tool 'discover'",
    )
    assert.equal(
      facadeVerdict(['one_tool', 'two_tool'], {
        facadeNames: FACADE_NAMES,
        minTools: 3,
      }),
      'exposes 2 tool(s), under the 3 floor',
    )
    assert.equal(
      facadeVerdict([], {
        facadeNames: FACADE_NAMES,
        minTools: 3,
      }),
      undefined,
    )
    assert.equal(
      facadeVerdict(['one', 'two', 'three'], {
        facadeNames: FACADE_NAMES,
        minTools: 3,
      }),
      undefined,
    )
  })

  it('collectServerFiles collects scripts, sorts them, and filters oversized or un-stat-able files', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-collect-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const smallA = writeFixtureFile(dir, 'b.mts', 'export const b = 1\n')
    const smallB = writeFixtureFile(dir, 'a.ts', 'export const a = 1\n')
    const big = writeFixtureFile(dir, 'huge.mts', 'export const big = 1\n')
    const broken = writeFixtureFile(
      dir,
      'unstatable.mts',
      'export const x = 1\n',
    )
    writeFixtureFile(dir, 'ignored.test.mts', 'export const t = 1\n')

    mockState.statSyncImpl = ((target: Parameters<typeof statSync>[0]) => {
      const p = String(target)
      if (p === big) {
        return { size: 2_000_001 } as ReturnType<typeof statSync>
      }
      if (p === broken) {
        throw new Error('ENOENT simulated')
      }
      return statSync(target)
    }) as typeof statSync

    const collected = await collectServerFiles(dir)
    assert.deepEqual(collected, [smallB, smallA])
  })

  it('main() reports clean trees, respects --quiet, and fails on facades or unresolved catalogs', async t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    const prevArgv = [...process.argv]
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      delete (FACADE_EXEMPTIONS as Record<string, string>)['exempt.mts']
    })

    // 1. Clean tree with non-MCP file + valid 3-tool MCP server + exempt server
    const cleanDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-clean-'))
    t.after(() => rmSync(cleanDir, { recursive: true, force: true }))
    mockState.setRepoRoot(cleanDir)

    writeFixtureFile(cleanDir, 'plain.mts', 'export const ok = true\n')
    const unreadablePath = writeFixtureFile(
      cleanDir,
      'unreadable.mts',
      'export const u = 1\n',
    )
    writeFixtureFile(
      cleanDir,
      'exempt.mts',
      `server.setRequestHandler('tools/list', () => {})
       server.setRequestHandler('tools/call', () => {})
       const tools = [{ name: 'execute', inputSchema: {} }]`,
    )
    ;(FACADE_EXEMPTIONS as Record<string, string>)['exempt.mts'] =
      'test exemption'
    writeFixtureFile(
      cleanDir,
      'valid-server.mts',
      `server.setRequestHandler('tools/list', () => {})
       server.setRequestHandler('tools/call', () => {})
       const tools = [
         { name: 'list_widgets', inputSchema: {} },
         { name: 'get_widget', inputSchema: {} },
         { name: 'delete_widget', inputSchema: {} },
       ]`,
    )

    mockState.readFileSyncImpl = ((
      target: Parameters<typeof readFileSync>[0],
      options?: Parameters<typeof readFileSync>[1],
    ) => {
      if (String(target) === unreadablePath) {
        throw new Error('EACCES simulated')
      }
      return readFileSync(target, options as BufferEncoding)
    }) as typeof readFileSync

    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      'mcp-servers-expose-named-tools: every MCP server exposes its real tools.',
    ])

    // 2. Clean tree with --quiet suppresses success output
    mockState.logs = []
    process.argv = ['node', 'script.mts', '--quiet']
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [])

    // 3. Tree with facade server + unresolved shared catalog server
    const badDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-bad-'))
    t.after(() => rmSync(badDir, { recursive: true, force: true }))
    mockState.setRepoRoot(badDir)
    mockState.readFileSyncImpl = readFileSync

    writeFixtureFile(
      badDir,
      'facade-server.mts',
      `server.setRequestHandler('tools/list', () => {})
       server.setRequestHandler('tools/call', () => {})
       const tools = [{ name: 'execute', inputSchema: {} }]`,
    )
    writeFixtureFile(
      badDir,
      'unresolved-shared.mts',
      `createMcpRequestHandler(server, missingCatalog)\n`,
    )

    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.match(mockState.fails[0] ?? '', /2 server\(s\) hide their surface/)
    assert.ok(
      mockState.fails.some(line =>
        line.includes("facade-server.mts: exposes the facade tool 'execute'"),
      ),
    )
    assert.ok(
      mockState.fails.some(line =>
        line.includes(
          'unresolved-shared.mts: does not resolve an explicit local tool catalog',
        ),
      ),
    )
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /mcp-servers-expose-named-tools\.mts/)
  })
})

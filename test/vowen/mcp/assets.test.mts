import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { stateStore } from '../../../src/vowen/mcp/state.mts'
import { assetDetails, service } from '../../../src/vowen/mcp/tools.mts'
import { SOURCE } from '../../../src/vowen/catalog.mts'
import { daemonStatus, stopDaemon } from '../../../src/vowen/daemon.mts'

async function stopBuiltDaemon(home) {
  await stopDaemon(home)
  const deadline = Date.now() + 5000
  while ((await daemonStatus(home)).running) {
    if (Date.now() >= deadline) {
      throw new Error('Built MCP daemon did not stop')
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('asset details applies documented profile and metadata defaults', () => {
  const base = {
    id: 'test/asset',
    source: 'asset.md',
    target: '.config/asset.md',
    kind: 'setting',
  }
  const universal = assetDetails({ ...base, profile: 'universal' }, 'body')
  assert.equal(universal.applicability, 'Declared universal context setting')
  assert.equal(
    assetDetails({ ...base, profile: 'rust' }, 'body').applicability,
    'Declared for the rust context profile',
  )
  assert.equal(universal.readOnly, true)
  assert.equal(universal.executable, false)
  assert.equal(universal.readiness, 'source-only')
  assert.equal(universal.installState, 'disabled')
  assert.deepEqual(universal.dependencies, [])
  assert.deepEqual(universal.externalDependencies, [])
  assert.deepEqual(universal.unresolvedDependencies, [])
  assert.deepEqual(universal.supportPaths, [])
  assert.deepEqual(universal.supportFiles, [])

  const rust = assetDetails(
    {
      ...base,
      profile: 'rust',
      applicability: 'Explicit policy',
      readOnly: false,
      executable: true,
      readiness: 'ready',
      installState: 'enabled',
      dependencies: ['settings/rustfmt'],
      externalDependencies: ['rustfmt'],
      unresolvedDependencies: ['cargo'],
      supportPaths: ['reference.md'],
      supportFiles: ['guide.md'],
    },
    'rust body',
  )
  assert.equal(rust.applicability, 'Explicit policy')
  assert.equal(rust.readOnly, false)
  assert.equal(rust.executable, true)
  assert.equal(rust.readiness, 'ready')
  assert.equal(rust.installState, 'enabled')
  assert.deepEqual(rust.dependencies, ['settings/rustfmt'])
  assert.deepEqual(rust.externalDependencies, ['rustfmt'])
  assert.deepEqual(rust.unresolvedDependencies, ['cargo'])
  assert.deepEqual(rust.supportPaths, ['reference.md'])
  assert.deepEqual(rust.supportFiles, ['guide.md'])
})

test(
  'MCP discovers canonical settings and agent assets without project writes',
  { skip: Boolean(process.env.VOWEN_NATIVE_OBSERVER_DIR) },
  t => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-assets-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const store = stateStore(home)
    const api = service(store)
    const before = readdirSync(home, { recursive: true }).toSorted()
    const assets = api.call('discover_assets')
    assert.ok(
      assets.some(asset => asset.id === 'context/universal/.editorconfig'),
    )
    assert.ok(assets.some(asset => asset.id === 'context/rust/rustfmt.toml'))
    assert.deepEqual(
      api
        .call('discover_assets', { profile: 'rust' })
        .map(asset => asset.profile),
      ['rust', 'rust'],
    )
    assert.deepEqual(api.call('discover_assets', { profile: 'unknown' }), [])
    const skills = api.call('discover_assets', { kind: 'skill' })
    assert.ok(
      skills.some(asset => asset.id === 'skill/vowen/writing-fast-tests'),
    )
    assert.ok(
      api
        .call('discover_assets', { kind: 'rule' })
        .some(asset => asset.id === 'rule/vowen/file-deletion'),
    )
    assert.ok(
      api
        .call('discover_assets', { kind: 'agent-guidance' })
        .some(asset => asset.id === 'guidance/agents'),
    )
    const hooks = api.call('discover_assets', { kind: 'hook' })
    assert.ok(
      hooks.some(asset => asset.id === 'hook/agent-prompt-budget-guard'),
    )
    assert.ok(hooks.every(asset => asset.installState === 'disabled'))
    assert.ok(hooks.every(asset => asset.readOnly && asset.executable))
    assert.ok(
      hooks.every(asset => asset.readiness.includes('withheld-unbundled')),
    )
    assert.ok(
      api
        .call('discover_assets', { kind: 'skill-support' })
        .some(asset => asset.id === 'skill-support/vowen-shared'),
    )
    assert.throws(() => api.call('discover_assets', { profile: 42 }))
    assert.throws(() => api.call('discover_assets', { unexpected: true }))
    assert.throws(
      () => api.call('catalog_list', { status: 'removed' }),
      /Invalid catalog status/,
    )
    assert.ok(
      api.call('catalog_list').every(entry => entry.status === 'active'),
    )
    assert.ok(
      api
        .call('catalog_list', { status: 'all' })
        .some(entry => entry.status === 'archived'),
    )
    assert.ok(api.call('codemods_list').length > 0)
    assert.throws(() => api.call('unknown_tool'), /Unknown tool: unknown_tool/)
    const inspected = api.call('inspect_asset', {
      id: 'context/universal/.editorconfig',
    })

    assert.equal(inspected.readOnly, true)
    assert.match(inspected.content, /charset/)
    const skill = api.call('inspect_asset', {
      id: 'skill/vowen/writing-fast-tests',
    })
    assert.equal(skill.kind, 'skill')
    assert.match(skill.content, /test/i)
    const rule = api.call('inspect_asset', { id: 'rule/vowen/file-deletion' })
    assert.equal(rule.kind, 'rule')
    assert.match(rule.content, /delet/i)
    const guidance = api.call('inspect_asset', { id: 'guidance/agents' })
    assert.equal(guidance.kind, 'agent-guidance')
    assert.match(guidance.content, /agent/i)
    const hook = api.call('inspect_asset', {
      id: 'hook/agent-prompt-budget-guard',
    })
    assert.equal(hook.readOnly, true)
    assert.equal(hook.executable, true)
    assert.equal(hook.installState, 'disabled')
    assert.match(hook.readiness, /withheld-unbundled/)
    assert.match(hook.content, /export|function/)
    assert.ok(
      hook.supportPaths.includes('packages/ai/catalog/hooks/vowen/_shared'),
    )
    assert.ok(
      hook.supportFiles.includes(
        'packages/ai/catalog/hooks/vowen/_shared/guard.mts',
      ),
    )
    const worktrees = api.call('inspect_asset', {
      id: 'skill/vowen/managing-worktrees',
    })
    assert.ok(worktrees.dependencies.includes('skill/vowen/tidying-worktrees'))
    assert.ok(
      worktrees.supportFiles.includes(
        'packages/ai/catalog/skills/vowen/_shared/scripts/safe-delete.mts',
      ),
    )
    assert.deepEqual(readdirSync(home, { recursive: true }).toSorted(), before)
    assert.throws(() =>
      api.call('inspect_asset', { id: 'context/excluded/private-hook' }),
    )
    assert.throws(() =>
      api.call('inspect_asset', { id: 'context/universal/../../outside' }),
    )
    assert.throws(() => api.call('inspect_asset', { id: 'hook/../../outside' }))
    assert.throws(() => api.call('inspect_asset', { id: '' }))
    const missingSource = service(store, undefined, () => null)
    assert.throws(
      () =>
        missingSource.call('inspect_asset', {
          id: 'context/universal/.editorconfig',
        }),
      /Missing context asset source/,
    )
  },
)

test(
  'built MCP exposes asset discovery and inspection over stdio',
  { skip: Boolean(process.env.VOWEN_NATIVE_OBSERVER_DIR) },
  t => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-built-assets-'))
    t.after(async () => {
      await stopBuiltDaemon(home)
      rmSync(home, { recursive: true, force: true })
    })
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'asset-test', version: '1' },
          capabilities: {},
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'discover_assets', arguments: { profile: 'rust' } },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'inspect_asset',
          arguments: { id: 'skill/vowen/writing-fast-tests' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'discover_assets', arguments: { kind: 'hook' } },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'inspect_asset',
          arguments: { id: 'hook/agent-prompt-budget-guard' },
        },
      },
    ]
    const result = spawnSync(
      process.execPath,
      [path.join(SOURCE, 'dist/bin/vowen-mcp.mts'), '--home', home],
      {
        input:
          messages.map(message => JSON.stringify(message)).join('\n') + '\n',
        encoding: 'utf8',
        timeout: 10_000,
      },
    )
    assert.equal(result.status, 0, result.stderr)
    const replies = result.stdout
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    assert.equal(replies[1].result.isError, false)
    assert.ok(
      replies[1].result.structuredContent.some(
        asset => asset.id === 'context/rust/rustfmt.toml',
      ),
    )
    assert.equal(replies[2].result.isError, false)
    assert.match(replies[2].result.structuredContent.content, /test/i)
    assert.equal(replies[3].result.isError, false)
    assert.ok(
      replies[3].result.structuredContent.some(
        asset =>
          asset.id === 'hook/agent-prompt-budget-guard' &&
          asset.installState === 'disabled',
      ),
    )
    assert.equal(replies[4].result.isError, false)
    assert.equal(replies[4].result.structuredContent.executable, true)
    assert.match(
      replies[4].result.structuredContent.readiness,
      /withheld-unbundled/,
    )
    assert.match(replies[4].result.structuredContent.content, /export|function/)
  },
)

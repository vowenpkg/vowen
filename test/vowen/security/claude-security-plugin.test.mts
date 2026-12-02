import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const pluginDir = path.join(rootDir, 'packages/claude-security-plugin')

async function readJson<T>(relativePath: string): Promise<T> {
  const fullPath = path.join(pluginDir, relativePath)
  return JSON.parse(await readFile(fullPath, 'utf8')) as T
}

interface PackageManifest {
  name: string
  version: string
  description: string
  license: string
  publishConfig?: { access?: string }
  files?: string[]
}

interface PluginManifest {
  name: string
  version: string
  description: string
  license: string
  hooks: string
  mcpServers: string
}

interface HookEntry {
  matcher?: string
  hooks?: Array<{ type?: string; command?: string }>
}

interface HooksConfig {
  hooks: Record<string, HookEntry[]>
}

interface McpConfig {
  mcpServers: Record<string, { command?: string }>
}

test('claude-plugin package.json defines publishable metadata and files', async () => {
  const pkg = await readJson<PackageManifest>('package.json')
  assert.equal(pkg.name, '@vowen/claude-security-plugin')
  assert.equal(pkg.version, '0.1.0')
  assert.equal(
    pkg.description,
    'Claude Code plugin bundling Vowen snapshot hooks and MCP server',
  )
  assert.equal(pkg.license, 'MIT')
  assert.deepEqual(pkg.publishConfig, { access: 'public', provenance: true })
  assert.deepEqual(pkg.files, [
    '.claude-plugin',
    'hooks',
    '.mcp.json',
    'README.md',
  ])
  for (const entry of pkg.files ?? []) {
    assert.equal(existsSync(path.join(pluginDir, entry)), true, entry)
  }
})

test('claude-plugin manifest references valid hooks and MCP configuration', async () => {
  const manifest = await readJson<PluginManifest>('.claude-plugin/plugin.json')
  assert.equal(manifest.name, 'vowen')
  assert.equal(manifest.version, '0.1.0')
  assert.ok(manifest.description.length > 0)
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.hooks, './hooks/hooks.json')
  assert.equal(manifest.mcpServers, './.mcp.json')
  assert.equal(existsSync(path.join(pluginDir, manifest.hooks)), true)
  assert.equal(existsSync(path.join(pluginDir, manifest.mcpServers)), true)
})

test('claude-plugin hooks.json wires all five snapshot hook events', async () => {
  const config = await readJson<HooksConfig>('hooks/hooks.json')
  const expectedEvents = [
    'PreToolUse',
    'PostToolUse',
    'SessionStart',
    'Stop',
    'UserPromptSubmit',
  ]
  assert.deepEqual(
    Object.keys(config.hooks).toSorted(),
    expectedEvents.toSorted(),
  )

  for (const eventName of expectedEvents) {
    const entries = config.hooks[eventName]
    assert.equal(Array.isArray(entries), true, eventName)
    assert.equal(entries.length, 1, eventName)
    const [entry] = entries
    if (eventName === 'PreToolUse') {
      assert.equal(entry.matcher, '.*')
    }
    assert.deepEqual(entry.hooks, [
      {
        type: 'command',
        command: `vowen-hook-snapshot ${eventName}`,
      },
    ])
  }
})

test('claude-plugin .mcp.json configures vowen-mcp server', async () => {
  const config = await readJson<McpConfig>('.mcp.json')
  assert.deepEqual(config, {
    mcpServers: {
      vowen: {
        command: 'vowen-mcp',
      },
    },
  })
})

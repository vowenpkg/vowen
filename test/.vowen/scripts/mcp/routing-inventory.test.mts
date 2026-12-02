import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.routingInventoryMocks')
const VIRTUAL_ROOT = path.resolve('/virtual-vowen-routing-inventory-root')

interface RoutingInventoryMockState {
  rootDir: string
}

const mockState: RoutingInventoryMockState = {
  rootDir: VIRTUAL_ROOT,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:routing-inventory-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = ${JSON.stringify(VIRTUAL_ROOT)}\n`,
      }
    }
    if (url === 'mock:routing-inventory-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { readFileSync as realReadFileSync } from 'node:fs'
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.routingInventoryMocks')]
          const virtualRoot = ${JSON.stringify(VIRTUAL_ROOT)}
          export function readFileSync(filePath, encoding) {
            const rel = path.relative(virtualRoot, filePath)
            return realReadFileSync(path.join(state.rootDir, rel), encoding)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/routing-inventory.mts')
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:routing-inventory-paths' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:routing-inventory-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { readVowenRoutingInventory } =
  await import('../../../../.vowen/scripts/mcp/routing-inventory.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function writeFixtureFile(
  rootDir: string,
  relPath: string,
  content: string,
): void {
  const fullPath = path.join(rootDir, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

test('readVowenRoutingInventory reads scripts, servers, workflows, and fallback publish workflow', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-routing-inv-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.rootDir = dir

  writeFixtureFile(
    dir,
    'package.json',
    JSON.stringify({
      scripts: {
        check: 'node check.mts',
        invalidScript: 123,
        'weekly-update:ci': 'node weekly.mts',
      },
    }),
  )
  writeFixtureFile(
    dir,
    '.mcp.json',
    JSON.stringify({
      mcpServers: {
        vowen: { command: 'node', args: ['server.mjs'] },
        'vowen-slack': { type: 'http', url: 'https://example.invalid/mcp' },
      },
    }),
  )
  writeFixtureFile(
    dir,
    '.github/workflows/cron-weekly-update.yml',
    `on:
  schedule:
    - cron: '0 0 * * 1'
  workflow_dispatch: true
`,
  )
  writeFixtureFile(
    dir,
    '.github/workflows/sweep-jobs.yml',
    `on:
  workflow_dispatch:
    inputs:
      target:
        description: target job
`,
  )
  writeFixtureFile(
    dir,
    'template/base/conditional/npm/.github/workflows/publish-npm.yml',
    `on:
  workflow_dispatch:
    inputs:
      tag:
        default: latest
`,
  )

  const inventory = readVowenRoutingInventory()
  assert.deepEqual(inventory.scripts, ['check', 'weekly-update:ci'])
  assert.deepEqual(inventory.servers, ['vowen', 'vowen-slack'])
  assert.deepEqual(inventory.workflows, [
    {
      name: 'cron-weekly-update.yml',
      path: '.github/workflows/cron-weekly-update.yml',
      inputs: [],
      dispatchable: true,
      scheduled: true,
    },
    {
      name: 'sweep-jobs.yml',
      path: '.github/workflows/sweep-jobs.yml',
      inputs: ['target'],
      dispatchable: true,
      scheduled: false,
    },
    {
      name: 'publish-npm.yml',
      path: 'template/base/conditional/npm/.github/workflows/publish-npm.yml',
      inputs: ['tag'],
      dispatchable: true,
      scheduled: false,
    },
  ])
  assert.deepEqual(inventory.diagnostics, [
    'package.json scripts.invalidScript is not a string.',
  ])
})

test('readVowenRoutingInventory reports diagnostics for missing, non-object, and malformed files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-routing-inv-bad-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.rootDir = dir

  // Missing package.json and .mcp.json, malformed/untriggered/invalid workflows
  writeFixtureFile(
    dir,
    '.github/workflows/cron-weekly-update.yml',
    'on:\n  workflow_dispatch: [\n',
  )
  writeFixtureFile(
    dir,
    '.github/workflows/sweep-jobs.yml',
    `on:
  schedule:
    - cron: '0 0 * * *'
`,
  )
  writeFixtureFile(
    dir,
    '.github/workflows/publish-npm.yml',
    `on:
  push:
    branches: [main]
`,
  )

  const first = readVowenRoutingInventory()
  assert.deepEqual(first.scripts, [])
  assert.deepEqual(first.servers, [])
  assert.deepEqual(first.workflows, [])
  assert.deepEqual(first.diagnostics, [
    'package.json scripts could not be verified.',
    '.mcp.json server names could not be verified.',
    '.github/workflows/cron-weekly-update.yml is malformed.',
    'Workflow target cron-weekly-update.yml is missing or invalid.',
    '.github/workflows/sweep-jobs.yml has no verified workflow_dispatch inputs.',
    'Workflow target sweep-jobs.yml is missing or invalid.',
    '.github/workflows/publish-npm.yml has no recognized manual or scheduled trigger.',
    'Workflow target publish-npm.yml is missing or invalid.',
  ])

  // Non-plain-object JSON and sweep-jobs.yml with workflow_dispatch lacking inputs
  writeFixtureFile(dir, 'package.json', '[]')
  writeFixtureFile(dir, '.mcp.json', '"not-an-object"')
  writeFixtureFile(
    dir,
    '.github/workflows/sweep-jobs.yml',
    `on:
  workflow_dispatch: {}
`,
  )

  const second = readVowenRoutingInventory()
  assert.deepEqual(second.scripts, [])
  assert.deepEqual(second.servers, [])
  assert.deepEqual(second.workflows, [])
  assert.equal(
    second.diagnostics.includes('package.json scripts could not be verified.'),
    true,
  )
  assert.equal(
    second.diagnostics.includes(
      '.mcp.json server names could not be verified.',
    ),
    true,
  )
  assert.equal(
    second.diagnostics.includes(
      '.github/workflows/sweep-jobs.yml has no verified workflow_dispatch inputs.',
    ),
    true,
  )
})

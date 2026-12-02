import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.mcpIntegrityPaths')

interface IntegrityMockState {
  repoRoot: string
  setRepoRoot?: ((value: string) => void) | undefined
}

const mockState: IntegrityMockState = {
  repoRoot: os.tmpdir(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:integrity-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpIntegrityPaths')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/vowen/integrity.mts') &&
      specifier === '../../paths.mts'
    ) {
      return { shortCircuit: true, url: 'mock:integrity-paths' }
    }
    return nextResolve(specifier, context)
  },
})

const { INTEGRITY_TOOL, externalToolIntegrityGuide } =
  await import('../../../../../.vowen/scripts/mcp/vowen/integrity.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('INTEGRITY_TOOL defines read-only metadata and enum schema', () => {
  assert.equal(INTEGRITY_TOOL.name, 'external_tool_integrity')
  assert.deepEqual(INTEGRITY_TOOL.annotations, { readOnlyHint: true })
  assert.equal(INTEGRITY_TOOL.inputSchema.type, 'object')
  assert.deepEqual(INTEGRITY_TOOL.inputSchema.properties.action.enum, [
    'add',
    'verify',
    'refresh',
  ])
  assert.equal(INTEGRITY_TOOL.inputSchema.additionalProperties, false)
})

test('externalToolIntegrityGuide rejects unsupported action values', () => {
  for (const badAction of ['remove', 42, null]) {
    const result = externalToolIntegrityGuide({ action: badAction })
    assert.equal(result.isError, true)
    assert.match(result.content[0]?.text ?? '', /Invalid integrity action/u)
  }
})

test('externalToolIntegrityGuide returns member read-only instructions when manifest is absent', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-integrity-absent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRepoRoot?.(dir)

  const allResult = externalToolIntegrityGuide({})
  assert.equal(allResult.isError, undefined)
  const parsed = JSON.parse(allResult.content[0]?.text ?? '{}') as {
    workingDirectory: string
    manifest: string
    manifestWritable: boolean
    operations: Array<{
      action: string
      script: string
      command: string | null
      instructions: string[]
    }>
  }

  assert.equal(parsed.workingDirectory, dir)
  assert.equal(parsed.manifest, '.vowen/scripts/setup/external-tools.json')
  assert.equal(parsed.manifestWritable, false)
  assert.deepEqual(
    parsed.operations.map(op => op.action),
    ['add', 'verify', 'refresh'],
  )
  assert.match(parsed.operations[0]!.instructions[1]!, /Preview only/u)
  assert.equal(parsed.operations[2]!.command, null)
  assert.match(
    parsed.operations[2]!.instructions[1]!,
    /Run refresh in Vowen against the canonical template/u,
  )
})

test('externalToolIntegrityGuide returns writable instructions and filters by action when manifest exists', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-integrity-present-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const manifestPath = path.join(
    dir,
    '.vowen',
    'scripts',
    'setup',
    'external-tools.json',
  )
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, '{}', 'utf8')
  mockState.setRepoRoot?.(dir)

  const addResult = externalToolIntegrityGuide({ action: 'add' })
  const addParsed = JSON.parse(addResult.content[0]?.text ?? '{}') as {
    manifestWritable: boolean
    operations: Array<{
      action: string
      command: string | null
      instructions: string[]
    }>
  }
  assert.equal(addParsed.manifestWritable, true)
  assert.equal(addParsed.operations.length, 1)
  assert.equal(addParsed.operations[0]!.action, 'add')
  assert.match(addParsed.operations[0]!.instructions[1]!, /--apply/u)

  const verifyResult = externalToolIntegrityGuide({ action: 'verify' })
  const verifyParsed = JSON.parse(verifyResult.content[0]?.text ?? '{}') as {
    operations: Array<{ action: string; command: string | null }>
  }
  assert.equal(verifyParsed.operations.length, 1)
  assert.equal(verifyParsed.operations[0]!.action, 'verify')
  assert.match(verifyParsed.operations[0]!.command ?? '', /verify\.mts/u)

  const refreshResult = externalToolIntegrityGuide({ action: 'refresh' })
  const refreshParsed = JSON.parse(refreshResult.content[0]?.text ?? '{}') as {
    operations: Array<{
      action: string
      command: string | null
      instructions: string[]
    }>
  }
  assert.equal(refreshParsed.operations.length, 1)
  assert.equal(refreshParsed.operations[0]!.action, 'refresh')
  assert.equal(
    refreshParsed.operations[0]!.command,
    'pnpm run integrity-refresh --tools-file .vowen/scripts/setup/external-tools.json',
  )
  assert.match(refreshParsed.operations[0]!.instructions[1]!, /--no-commit/u)
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { CredentialStatus } from '../../../../../.vowen/scripts/lib/auth-status.mts'
import type {
  LedgerReport,
  LedgerReportOptions,
} from '../../../../../.vowen/scripts/spend/ledger-report.mts'

const MOCK_KEY = Symbol.for('vowen.test.mcpKnowledgeMocks')

interface KnowledgeMockState {
  repoRoot: string
  setRepoRoot?: ((value: string) => void) | undefined
  credentials: CredentialStatus[]
  formatCredentialsCalls: CredentialStatus[][]
  ledgerCalls: Array<LedgerReportOptions | undefined>
  ledgerReport: LedgerReport
}

const mockState: KnowledgeMockState = {
  repoRoot: os.tmpdir(),
  credentials: [],
  formatCredentialsCalls: [],
  ledgerCalls: [],
  ledgerReport: {
    harness: 'claude',
    billsMarginalMoney: false,
    billingType: 'subscription',
    rows: [],
    seatTier: 'pro',
    windowDays: 30,
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:knowledge-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpKnowledgeMocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:knowledge-auth-status') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpKnowledgeMocks')]
          export async function readAllCredentials() {
            return state.credentials
          }
          export function formatCredentials(statuses) {
            state.formatCredentialsCalls.push(statuses)
            return statuses.map(s => s.name + ':' + s.state).join('\\n')
          }
        `,
      }
    }
    if (url === 'mock:knowledge-ledger-report') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpKnowledgeMocks')]
          export async function buildLedgerReport(options) {
            state.ledgerCalls.push(options)
            return { ...state.ledgerReport, windowDays: options?.windowDays ?? 30 }
          }
          export function formatLedgerReport(report) {
            return 'ledger:' + (report.harness ?? 'none') + ':' + report.windowDays
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/vowen/knowledge.mts')
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:knowledge-paths' }
      }
      if (specifier === '../../lib/auth-status.mts') {
        return { shortCircuit: true, url: 'mock:knowledge-auth-status' }
      }
      if (specifier === '../../spend/ledger-report.mts') {
        return { shortCircuit: true, url: 'mock:knowledge-ledger-report' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runRepoKnowledgeTool } =
  await import('../../../../../.vowen/scripts/mcp/vowen/knowledge.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const noopRunner = async () => ({
  content: [{ type: 'text' as const, text: 'unused' }],
})

function writeOwnershipManifest(
  repoDir: string,
  files: Record<string, { owner?: string; tracked?: boolean }>,
): void {
  const manifestPath = path.join(
    repoDir,
    'scripts',
    'repo',
    'commit-sync',
    'manifest',
    'vowen-files.json',
  )
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify({ files }), 'utf8')
}

test('runRepoKnowledgeTool returns undefined for unknown tools and delegates built-in guides', async () => {
  assert.equal(
    await runRepoKnowledgeTool('unknown_tool', {}, noopRunner),
    undefined,
  )

  const recommendRes = await runRepoKnowledgeTool(
    'recommend_mcp',
    { task: 'slack thread' },
    noopRunner,
  )
  assert.match(recommendRes?.content[0]?.text ?? '', /Slack/u)

  const bypassRes = await runRepoKnowledgeTool(
    'hook_bypass',
    { query: '' },
    noopRunner,
  )
  assert.equal(bypassRes?.isError, true)

  const integrityRes = await runRepoKnowledgeTool(
    'external_tool_integrity',
    { action: 'verify' },
    noopRunner,
  )
  assert.match(integrityRes?.content[0]?.text ?? '', /"action":"verify"/u)
})

test('runRepoKnowledgeTool delegates fix_mermaid_diagrams with and without --check', async () => {
  const calls: Array<{ script: string; args?: string[] | undefined }> = []
  const runScript = async (script: string, args?: string[]) => {
    calls.push({ script, args })
    return { content: [{ type: 'text' as const, text: 'fixed' }] }
  }

  const fixRes = await runRepoKnowledgeTool(
    'fix_mermaid_diagrams',
    { file: 'docs/a.md' },
    runScript,
  )
  assert.equal(fixRes?.content[0]?.text, 'fixed')

  await runRepoKnowledgeTool(
    'fix_mermaid_diagrams',
    { file: 'docs/b.md', check: true },
    runScript,
  )

  assert.deepEqual(calls, [
    { script: 'scripts/repo/gen/mermaid-github-safe.mts', args: ['docs/a.md'] },
    {
      script: 'scripts/repo/gen/mermaid-github-safe.mts',
      args: ['--check', 'docs/b.md'],
    },
  ])
})

test('runRepoKnowledgeTool handles spend_usage harness and windowDays validation', async () => {
  mockState.ledgerCalls.length = 0

  const claudeRes = await runRepoKnowledgeTool(
    'spend_usage',
    { harness: 'claude', windowDays: 7 },
    noopRunner,
  )
  assert.equal(claudeRes?.content[0]?.text, 'ledger:claude:7')

  await runRepoKnowledgeTool(
    'spend_usage',
    { harness: 'codex', windowDays: 'bad' },
    noopRunner,
  )
  await runRepoKnowledgeTool('spend_usage', { harness: 'unknown' }, noopRunner)
  await runRepoKnowledgeTool('spend_usage', { harness: 'other' }, noopRunner)

  assert.deepEqual(mockState.ledgerCalls, [
    { harness: 'claude', windowDays: 7 },
    { harness: 'codex', windowDays: 30 },
    { harness: 'unknown', windowDays: 30 },
    { harness: undefined, windowDays: 30 },
  ])
})

test('runRepoKnowledgeTool handles auth_status with live and dead credentials', async () => {
  mockState.formatCredentialsCalls.length = 0
  mockState.credentials = [
    { name: 'gh', state: 'ok', detail: 'logged in', remedy: 'pnpm gh login' },
    {
      name: 'npm',
      state: 'absent',
      detail: 'not set',
      remedy: 'pnpm npm login',
    },
  ]
  const okRes = await runRepoKnowledgeTool('auth_status', {}, noopRunner)
  assert.equal(okRes?.isError, false)
  assert.equal(okRes?.content[0]?.text, 'gh:ok\nnpm:absent')

  mockState.credentials = [
    { name: 'gh', state: 'dead', detail: 'expired', remedy: 'pnpm gh login' },
  ]
  const deadRes = await runRepoKnowledgeTool('auth_status', {}, noopRunner)
  assert.equal(deadRes?.isError, true)
  assert.equal(deadRes?.content[0]?.text, 'gh:dead')
})

test('runRepoKnowledgeTool handles file_ownership queries across missing, clean, and loose manifests', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-knowledge-owner-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRepoRoot?.(dir)

  // 1. Missing ownership manifest
  const missingRes = await runRepoKnowledgeTool(
    'file_ownership',
    { query: 'owner', path: 'src/a.ts' },
    noopRunner,
  )
  assert.equal(missingRes?.isError, true)
  assert.match(missingRes?.content[0]?.text ?? '', /No ownership map at/u)

  // 2. Manifest with no loose files and unset/tracked combinations
  writeOwnershipManifest(dir, {
    'scripts/vowen/core.mts': { owner: 'vowen', tracked: true },
    'scripts/repo/local.mts': {},
  })

  const segRes = await runRepoKnowledgeTool(
    'file_ownership',
    { query: 'segmented_dirs' },
    noopRunner,
  )
  assert.equal(segRes?.content[0]?.text, 'scripts')

  const cleanLooseRes = await runRepoKnowledgeTool(
    'file_ownership',
    { query: 'loose_files' },
    noopRunner,
  )
  assert.equal(
    cleanLooseRes?.content[0]?.text,
    'No tracked file sits loose in a segmented directory.',
  )

  const missingPathRes = await runRepoKnowledgeTool(
    'file_ownership',
    {},
    noopRunner,
  )
  assert.equal(missingPathRes?.isError, true)
  assert.equal(
    missingPathRes?.content[0]?.text,
    'The "owner" query needs a path.',
  )

  const ownedRes = await runRepoKnowledgeTool(
    'file_ownership',
    { path: 'scripts/vowen/core.mts' },
    noopRunner,
  )
  assert.equal(
    ownedRes?.content[0]?.text,
    'scripts/vowen/core.mts: owner=vowen tracked=true',
  )

  const unsetRes = await runRepoKnowledgeTool(
    'file_ownership',
    { query: 'owner', path: 'scripts/repo/local.mts' },
    noopRunner,
  )
  assert.equal(
    unsetRes?.content[0]?.text,
    'scripts/repo/local.mts: owner=unset tracked=false',
  )

  const unmappedRes = await runRepoKnowledgeTool(
    'file_ownership',
    { query: 'owner', path: 'unmapped/file.ts' },
    noopRunner,
  )
  assert.equal(
    unmappedRes?.content[0]?.text,
    'unmapped/file.ts: not in the ownership map',
  )

  // 3. Manifest with loose tracked files
  writeOwnershipManifest(dir, {
    'scripts/vowen/core.mts': { owner: 'vowen', tracked: true },
    'scripts/stray.mts': { owner: 'repo', tracked: true },
  })
  const looseRes = await runRepoKnowledgeTool(
    'file_ownership',
    { query: 'loose_files' },
    noopRunner,
  )
  assert.equal(looseRes?.content[0]?.text, 'scripts/stray.mts')
})

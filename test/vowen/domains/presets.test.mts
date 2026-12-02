import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as aiPkg from '../../../packages/ai/index.mts'
import * as checkPkg from '../../../packages/check/index.mts'
import * as fmtPkg from '../../../packages/fmt/index.mts'
import * as lintPkg from '../../../packages/lint/index.mts'
import * as mcpPkg from '../../../packages/mcp/index.mts'
import * as pastaPkg from '../../../packages/pasta/index.mts'
import * as secPkg from '../../../packages/sec/index.mts'
import * as shipPkg from '../../../packages/ship/index.mts'
import {
  DOMAIN_PACKAGES,
  getDomainPreset,
  listDomainPresets,
  resolvePresetSelections,
} from '../../../src/vowen/presets.mts'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

test('every domain package exports its presets, lookup, and metadata', () => {
  assert.equal(secPkg.SEC_DOMAIN, 'sec')
  assert.equal(secPkg.getSecPreset('recommended')?.id, 'sec/recommended')
  assert.equal(secPkg.getSecPreset('missing'), undefined)
  assert.equal(secPkg.listSecPresets().length, 3)
  assert.equal(secPkg.VPG_PACKAGE, '@vowen/purl-guard')
  assert.equal(secPkg.VPG_CRATE, 'vowen-purl-guard')
  assert.ok(
    secPkg.SECURITY_SCANNER_PACKAGES.includes('@vowen/security-scanner-core'),
  )

  assert.equal(aiPkg.AI_DOMAIN, 'ai')
  assert.equal(aiPkg.getAiPreset('claude')?.id, 'ai/claude')
  assert.equal(aiPkg.getAiPreset('missing'), undefined)
  assert.equal(aiPkg.listAiPresets().length, 3)

  assert.equal(mcpPkg.MCP_DOMAIN, 'mcp')
  assert.equal(mcpPkg.getMcpPreset('recommended')?.id, 'mcp/recommended')
  assert.equal(mcpPkg.getMcpPreset('missing'), undefined)
  assert.equal(mcpPkg.listMcpPresets().length, 1)

  assert.equal(checkPkg.CHECK_DOMAIN, 'check')
  assert.equal(checkPkg.getCheckPreset('ci')?.id, 'check/ci')
  assert.equal(checkPkg.getCheckPreset('missing'), undefined)
  assert.equal(checkPkg.listCheckPresets().length, 2)

  assert.equal(lintPkg.LINT_DOMAIN, 'lint')
  assert.equal(lintPkg.getLintPreset('strict')?.id, 'lint/strict')
  assert.equal(lintPkg.getLintPreset('missing'), undefined)
  assert.equal(lintPkg.listLintPresets().length, 2)

  assert.equal(fmtPkg.FMT_DOMAIN, 'fmt')
  assert.equal(fmtPkg.getFmtPreset('assets')?.id, 'fmt/assets')
  assert.equal(fmtPkg.getFmtPreset('missing'), undefined)
  assert.equal(fmtPkg.listFmtPresets().length, 2)

  assert.equal(pastaPkg.PASTA_DOMAIN, 'pasta')
  assert.equal(pastaPkg.getPastaPreset('codemods')?.id, 'pasta/codemods')
  assert.equal(pastaPkg.getPastaPreset('missing'), undefined)
  assert.equal(pastaPkg.listPastaPresets().length, 2)

  assert.equal(shipPkg.SHIP_DOMAIN, 'ship')
  assert.equal(shipPkg.getShipPreset('npm')?.id, 'ship/npm')
  assert.equal(shipPkg.getShipPreset('missing'), undefined)
  assert.equal(shipPkg.listShipPresets().length, 3)
})

test('@vowen/ai/hooks and @vowen/ai/skills discover repo assets and handle missing roots', () => {
  const hooks = aiPkg.listAiHooks(root)
  assert.ok(hooks.includes('prefix-subdir-guard'))
  assert.deepEqual(aiPkg.listAiHooks('/nonexistent-vowen-root-xyz'), [])

  const skills = aiPkg.listAiSkills(root)
  assert.ok(skills.includes('auditing-gha'))
  assert.deepEqual(aiPkg.listAiSkills('/nonexistent-vowen-root-xyz'), [])
})

test('@vowen/cli composes, filters, deduplicates, and validates domain presets', () => {
  assert.ok(DOMAIN_PACKAGES.includes('@vowen/pasta'))
  assert.ok(DOMAIN_PACKAGES.includes('@vowen/ship'))

  const all = listDomainPresets()
  assert.equal(all.length, 18)
  assert.equal(listDomainPresets('sec').length, 3)
  assert.equal(getDomainPreset('pasta/recommended')?.domain, 'pasta')
  assert.equal(getDomainPreset('nope/missing'), undefined)

  const resolved = resolvePresetSelections([
    'sec',
    'ai/claude',
    'sec/recommended',
    'pasta',
    'ship',
  ])
  assert.deepEqual(
    resolved.map(p => p.id),
    ['sec/recommended', 'ai/claude', 'pasta/recommended', 'ship/recommended'],
  )

  assert.throws(
    () => resolvePresetSelections(['unknown-domain']),
    /Unknown Vowen preset: unknown-domain/u,
  )
})

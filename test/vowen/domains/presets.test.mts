import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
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
  VOWEN_PRESET_VERSION,
  getDomainPreset,
  listDomainPresets,
  readVowenPresetVersion,
  resolvePresetDevDependencies,
  resolvePresetIds,
  resolvePresetSelections,
  resolvePresetSnippets,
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
  assert.equal(secPkg.VPG_PACKAGE, '@vowen/guard')
  assert.equal(secPkg.VPG_CRATE, 'vowen-purl-guard')
  assert.ok(
    secPkg.SECURITY_SCANNER_PACKAGES.includes('@vowen/core-security-scanner'),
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
  assert.equal(checkPkg.getCheckPreset('ast-grep')?.id, 'check/ast-grep')
  assert.equal(checkPkg.getCheckPreset('ci')?.id, 'check/ci')
  assert.equal(checkPkg.getCheckPreset('missing'), undefined)
  assert.equal(checkPkg.listCheckPresets().length, 3)

  assert.equal(lintPkg.LINT_DOMAIN, 'lint')
  assert.equal(lintPkg.getLintPreset('ast-grep')?.id, 'lint/ast-grep')
  assert.equal(lintPkg.getLintPreset('strict')?.id, 'lint/strict')
  assert.equal(lintPkg.getLintPreset('missing'), undefined)
  assert.equal(lintPkg.listLintPresets().length, 3)

  assert.equal(fmtPkg.FMT_DOMAIN, 'fmt')
  assert.equal(fmtPkg.getFmtPreset('assets')?.id, 'fmt/assets')
  assert.equal(fmtPkg.getFmtPreset('missing'), undefined)
  assert.equal(fmtPkg.listFmtPresets().length, 2)

  assert.equal(pastaPkg.PASTA_DOMAIN, 'pasta')
  assert.equal(pastaPkg.getPastaPreset('codemods')?.id, 'pasta/codemods')
  assert.equal(pastaPkg.getPastaPreset('missing'), undefined)
  assert.equal(pastaPkg.listPastaPresets().length, 2)

  assert.equal(shipPkg.SHIP_DOMAIN, 'ship')
  assert.equal(shipPkg.getShipPreset('brew')?.id, 'ship/brew')
  assert.equal(shipPkg.getShipPreset('npm')?.id, 'ship/npm')
  assert.equal(shipPkg.getShipPreset('missing'), undefined)
  assert.equal(shipPkg.listShipPresets().length, 4)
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
  assert.equal(all.length, 21)
  assert.equal(listDomainPresets('sec').length, 3)
  assert.deepEqual(listDomainPresets('missing'), [])
  for (const preset of all) {
    assert.equal(getDomainPreset(preset.id), preset)
  }
  assert.equal(getDomainPreset('lint/ast-grep')?.domain, 'lint')
  assert.equal(getDomainPreset('check/ast-grep')?.domain, 'check')
  assert.equal(getDomainPreset('pasta/recommended')?.domain, 'pasta')
  assert.equal(getDomainPreset('nope/missing'), undefined)

  const resolved = resolvePresetSelections([
    'sec',
    'ai/claude',
    'sec/recommended',
    'lint/ast-grep',
    'check/ast-grep',
    'pasta',
    'ship',
  ])
  assert.deepEqual(
    resolved.map(p => p.id),
    [
      'sec/recommended',
      'ai/claude',
      'lint/ast-grep',
      'check/ast-grep',
      'pasta/recommended',
      'ship/recommended',
    ],
  )

  assert.throws(
    () => resolvePresetSelections(['unknown-domain']),
    /Unknown Vowen preset: unknown-domain/u,
  )
})

test('resolvePresetIds, resolvePresetSnippets, resolvePresetDevDependencies, and readVowenPresetVersion cover expansion and fallbacks', () => {
  const presets = resolvePresetSelections(['fmt', 'check/ci', 'mcp'])
  assert.deepEqual(resolvePresetIds(presets), [
    'fmt/recommended',
    'check/ci',
    'mcp/recommended',
  ])
  assert.deepEqual(resolvePresetIds([{ id: 'custom/unmapped' }]), [
    'custom/unmapped',
  ])
  const snippets = resolvePresetSnippets(presets)
  assert.ok(snippets.includes('repository/commands'))
  assert.ok(snippets.includes('settings/editorconfig'))
  assert.ok(snippets.includes('action/check'))
  assert.deepEqual(resolvePresetSnippets([{ id: 'custom/unmapped' }]), [])

  const devDeps = resolvePresetDevDependencies(presets, '0.1.0')
  assert.deepEqual(devDeps, {
    '@vowen/check': '0.1.0',
    '@vowen/fmt': '0.1.0',
    '@vowen/mcp': '0.1.0',
  })
  assert.deepEqual(resolvePresetDevDependencies([{ id: 'empty/no-pkgs' }]), {})
  assert.deepEqual(
    resolvePresetDevDependencies(
      [{ id: 'custom/with-pkgs', packages: ['@vowen/custom'] }],
      '0.2.0',
    ),
    { '@vowen/custom': '0.2.0' },
  )
  assert.ok(/^\d+\.\d+\.\d+/u.test(VOWEN_PRESET_VERSION))

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-preset-version-'))
  try {
    const emptyPkgPath = path.join(tmp, 'empty-package.json')
    writeFileSync(emptyPkgPath, JSON.stringify({ name: 'no-version' }))
    assert.equal(readVowenPresetVersion(emptyPkgPath), '0.1.0')
    assert.equal(
      readVowenPresetVersion(path.join(tmp, 'missing-package.json')),
      '0.1.0',
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

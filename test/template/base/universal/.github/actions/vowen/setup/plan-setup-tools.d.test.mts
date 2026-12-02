import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  ToolsProbe,
  planChecksumsEnvExports as PlanChecksumsEnvExportsDecl,
  planPnpmEnvExports as PlanPnpmEnvExportsDecl,
  toolsNamespace as ToolsNamespaceDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-tools.d.mts'
import {
  planChecksumsEnvExports,
  planPnpmEnvExports,
  toolsNamespace,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-tools.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-tools.d.mts',
    import.meta.url,
  ),
)

describe('plan-setup-tools.d.mts', () => {
  it('declares ToolsProbe, toolsNamespace, planChecksumsEnvExports, and planPnpmEnvExports', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface ToolsProbe {',
      'export declare function toolsNamespace(hasToolsKey: boolean): string',
      'export declare function planChecksumsEnvExports(options: {',
      'export declare function planPnpmEnvExports(options: {',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedToolsNamespace: typeof ToolsNamespaceDecl = toolsNamespace
    const typedPlanChecksums: typeof PlanChecksumsEnvExportsDecl =
      planChecksumsEnvExports
    const typedPlanPnpm: typeof PlanPnpmEnvExportsDecl = planPnpmEnvExports

    const probe: ToolsProbe = (_toolsFile, keys) => keys.includes('tools')
    assert.equal(typedToolsNamespace(probe('tools.json', ['tools'])), 'tools')
    assert.equal(typedToolsNamespace(probe('tools.json', [])), '')

    assert.deepEqual(
      typedPlanChecksums({ extendedEnv: 'true', toolsDest: '/tmp/tools.json' }),
      ['VOWEN_TOOL_CHECKSUMS_FILE=/tmp/tools.json'],
    )
    assert.deepEqual(
      typedPlanChecksums({
        extendedEnv: 'false',
        toolsDest: '/tmp/tools.json',
      }),
      [],
    )

    assert.deepEqual(
      typedPlanPnpm({
        asset: 'pnpm.tgz',
        extendedEnv: 'true',
        integrity: 'sha512-abc==',
        platform: 'linux-x64',
        pnpmBin: '/opt/pnpm/bin/pnpm',
        pnpmDir: '/opt/pnpm',
        version: '11.0.0',
      }),
      [
        'VOWEN_TOOL_PNPM_VERSION=11.0.0',
        'VOWEN_TOOL_PNPM_PLATFORM=linux-x64',
        'VOWEN_TOOL_PNPM_ASSET=pnpm.tgz',
        'VOWEN_TOOL_PNPM_INTEGRITY=sha512-abc==',
        'VOWEN_TOOL_PNPM_BIN=/opt/pnpm/bin/pnpm',
        'VOWEN_TOOL_PNPM_DIR=/opt/pnpm',
      ],
    )
    assert.deepEqual(
      typedPlanPnpm({
        asset: 'pnpm.tgz',
        extendedEnv: 'false',
        integrity: 'sha512-abc==',
        platform: 'linux-x64',
        pnpmBin: '/opt/pnpm/bin/pnpm',
        pnpmDir: '/opt/pnpm',
        version: '11.0.0',
      }),
      [],
    )
  })
})

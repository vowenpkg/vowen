import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  MiseCatalogReader,
  MiseInstallPlan,
  installMise as InstallMiseDecl,
  miseInstallPlan as MiseInstallPlanDecl,
  misePolicyEnvironment as MisePolicyEnvironmentDecl,
  vowenMinimumReleaseAgeMinutes as VowenMinimumReleaseAgeMinutesDecl,
} from '../../../../../.vowen/scripts/setup/lib/install-mise.d.mts'
import {
  installMise,
  miseInstallPlan,
  misePolicyEnvironment,
  vowenMinimumReleaseAgeMinutes,
} from '../../../../../.vowen/scripts/setup/lib/install-mise.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/install-mise.d.mts',
    import.meta.url,
  ),
)

describe('install-mise.d.mts', () => {
  it('declares every typed export matching install-mise.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface MiseInstallPlan {',
      'export type MiseCatalogReader =',
      'export declare function vowenMinimumReleaseAgeMinutes(',
      'export declare function installMise(platform: string): string',
      'export declare function miseInstallPlan(',
      'export declare function misePolicyEnvironment(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedMinAge: typeof VowenMinimumReleaseAgeMinutesDecl =
      vowenMinimumReleaseAgeMinutes
    const typedInstallMise: typeof InstallMiseDecl = installMise
    const typedPlanFn: typeof MiseInstallPlanDecl = miseInstallPlan
    const typedPolicyFn: typeof MisePolicyEnvironmentDecl =
      misePolicyEnvironment

    assert.equal(typeof typedInstallMise, 'function')
    assert.equal(
      typedMinAge(() => 'minimumReleaseAge: 1440\n'),
      1440,
    )

    const catalog: Record<string, string> = {
      'mise.binaryName': 'mise',
      'mise.misePolicy.autoInstall': 'false',
      'mise.misePolicy.autoUpdate': 'false',
      'mise.misePolicy.execAutoInstall': 'false',
      'mise.misePolicy.idiomaticVersionFileEnableTools': '["node","rust","go"]',
      'mise.misePolicy.locked': 'true',
      'mise.misePolicy.notFoundAutoInstall': 'false',
      'mise.misePolicy.notFoundSystemFallback': 'false',
      'mise.misePolicy.paranoid': 'true',
      'mise.misePolicy.registryFloating': 'false',
      'mise.misePolicy.safe': 'true',
      'mise.misePolicy.useVersionsHost': 'false',
      'mise.misePolicy.useVersionsHostTrack': 'false',
      'mise.platforms.darwin-arm64.asset': 'mise-v2025.1.0-macos-arm64.tar.gz',
      'mise.platforms.darwin-arm64.binary': 'mise/bin/mise',
      'mise.platforms.darwin-arm64.integrity': 'sha256-abc=',
      'mise.repository': 'github:jdx/mise',
      'mise.version': '2025.1.0',
    }
    const readCatalog: MiseCatalogReader = (...keys) => catalog[keys.join('.')]

    const plan: MiseInstallPlan = typedPlanFn('darwin-arm64', readCatalog)
    assert.equal(plan.version, '2025.1.0')
    assert.equal(
      plan.url,
      'https://github.com/jdx/mise/releases/download/v2025.1.0/mise-v2025.1.0-macos-arm64.tar.gz',
    )

    const env = typedPolicyFn(readCatalog, () => 1440)
    assert.equal(env['MISE_LOCKED'], '1')
    assert.equal(env['MISE_MINIMUM_RELEASE_AGE'], '1440m')
  })
})

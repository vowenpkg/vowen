import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  ManagedPnpmProbe,
  managedZshStartupContent as ManagedZshStartupContentDecl,
  planManagedPnpmProbes as PlanManagedPnpmProbesDecl,
} from '../../../../../.vowen/scripts/setup/lib/pnpm-path-policy.d.mts'
import {
  managedZshStartupContent,
  planManagedPnpmProbes,
} from '../../../../../.vowen/scripts/setup/lib/pnpm-path-policy.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/pnpm-path-policy.d.mts',
    import.meta.url,
  ),
)

describe('pnpm-path-policy.d.mts', () => {
  it('declares ManagedPnpmProbe, planManagedPnpmProbes, and managedZshStartupContent matching pnpm-path-policy.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface ManagedPnpmProbe {',
      'export function planManagedPnpmProbes(',
      'export function managedZshStartupContent(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedPlanProbes: typeof PlanManagedPnpmProbesDecl =
      planManagedPnpmProbes
    const typedZshContent: typeof ManagedZshStartupContentDecl =
      managedZshStartupContent

    const linuxProbes: [ManagedPnpmProbe, ManagedPnpmProbe] = typedPlanProbes(
      'linux',
      '/opt/vowen/rack',
      '/opt/vowen/bin',
    )
    assert.deepEqual(linuxProbes, [
      {
        file: path.posix.join('/opt/vowen/rack', 'pnpm'),
        args: ['--version'],
        shell: false,
        timeout: 5000,
      },
      {
        file: path.posix.join('/opt/vowen/bin', 'pnpm'),
        args: ['--version'],
        shell: false,
        timeout: 5000,
      },
    ])

    const winProbes: [ManagedPnpmProbe, ManagedPnpmProbe] = typedPlanProbes(
      'win32',
      'C:\\vowen\\rack',
      'C:\\vowen\\bin',
    )
    assert.equal(winProbes[0].shell, false)
    assert.equal(winProbes[1].shell, true)
    assert.equal(winProbes[0].timeout, 5000)
    assert.equal(winProbes[1].timeout, 5000)
    assert.match(winProbes[0].file, /pnpm\.exe$/u)
    assert.match(winProbes[1].file, /pnpm\.cmd$/u)

    const generated = typedZshContent('/tmp/.zshrc', 'export FOO=1\n')
    assert.match(generated, /^export FOO=1\n/u)
    assert.match(generated, /# Vowen managed pnpm PATH/u)
    assert.equal(typedZshContent('/tmp/.zshrc', generated), generated)
    assert.throws(
      () =>
        typedZshContent(
          '/tmp/.zshrc',
          '# Vowen managed pnpm PATH\n# edited by user\n',
        ),
      /Managed pnpm activation failed/u,
    )
  })
})

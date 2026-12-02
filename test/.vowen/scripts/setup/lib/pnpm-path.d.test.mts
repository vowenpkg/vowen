import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  ManagedPnpmEnvironment,
  ManagedPnpmOptions,
  activateManagedPnpm as ActivateManagedPnpmDecl,
  persistZshActivation as PersistZshActivationDecl,
  prioritizeManagedBin as PrioritizeManagedBinDecl,
  probePnpmVersion as ProbePnpmVersionDecl,
  readCanonicalPin as ReadCanonicalPinDecl,
  recoverableError as RecoverableErrorDecl,
  verifyManagedPnpm as VerifyManagedPnpmDecl,
} from '../../../../../.vowen/scripts/setup/lib/pnpm-path.d.mts'
import {
  activateManagedPnpm,
  persistZshActivation,
  prioritizeManagedBin,
  probePnpmVersion,
  readCanonicalPin,
  recoverableError,
  verifyManagedPnpm,
} from '../../../../../.vowen/scripts/setup/lib/pnpm-path.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/pnpm-path.d.mts',
    import.meta.url,
  ),
)

function writeVersionBinary(file: string, version = '12.23.0'): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, 'utf8')
  chmodSync(file, 0o755)
}

describe('pnpm-path.d.mts', () => {
  it('declares every runtime export and type surface matching pnpm-path.mjs', t => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface ManagedPnpmEnvironment {',
      'export interface ManagedPnpmOptions {',
      'export function prioritizeManagedBin(',
      'export function activateManagedPnpm(',
      'export function verifyManagedPnpm(',
      'export function readCanonicalPin(manifest: string): string',
      'export function probePnpmVersion(',
      'export function persistZshActivation(',
      'export function recoverableError(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedPrioritize: typeof PrioritizeManagedBinDecl =
      prioritizeManagedBin
    const typedActivate: typeof ActivateManagedPnpmDecl = activateManagedPnpm
    const typedVerify: typeof VerifyManagedPnpmDecl = verifyManagedPnpm
    const typedReadPin: typeof ReadCanonicalPinDecl = readCanonicalPin
    const typedProbe: typeof ProbePnpmVersionDecl = probePnpmVersion
    const typedPersistZsh: typeof PersistZshActivationDecl =
      persistZshActivation
    const typedRecoverableError: typeof RecoverableErrorDecl = recoverableError

    assert.equal(typedActivate({ ci: true }), undefined)
    assert.equal(
      typedPrioritize('/usr/bin:/managed/bin', { binDir: '/managed/bin' }),
      '/managed/bin:/usr/bin',
    )

    const err = typedRecoverableError('needs setup')
    assert.equal(err.code, 'ERR_MANAGED_PNPM_SETUP_REQUIRED')
    assert.equal(err.message, 'needs setup')

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-path-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const rackDir = path.join(dir, 'rack')
    const binDir = path.join(dir, 'bin')
    const zdotDir = path.join(dir, 'zdot')
    mkdirSync(zdotDir, { recursive: true })
    const manifest = path.join(dir, 'tools.json')
    writeFileSync(manifest, '{"tools":{"pnpm":{"version":"12.23.0"}}}\n')
    writeVersionBinary(path.join(rackDir, 'pnpm'))
    writeVersionBinary(path.join(binDir, 'pnpm'))

    assert.equal(typedReadPin(manifest), '12.23.0')

    const environment: ManagedPnpmEnvironment = {
      PATH: '/usr/bin',
      SHELL: '/bin/zsh',
      ZDOTDIR: zdotDir,
    }
    assert.equal(
      typedProbe(
        {
          args: ['--version'],
          file: path.join(binDir, 'pnpm'),
          shell: false,
          timeout: 5000,
        },
        environment,
      ),
      '12.23.0',
    )

    const options: ManagedPnpmOptions = {
      binDir,
      ci: false,
      environment,
      home: dir,
      manifest,
      platform: 'linux',
      rackDir,
    }
    assert.equal(typedVerify(options, 'linux', environment, binDir), '12.23.0')
    typedPersistZsh(options, environment)
    assert.match(
      readFileSync(path.join(zdotDir, '.zshrc'), 'utf8'),
      /# Vowen managed pnpm PATH/u,
    )

    const activated = typedActivate(options)
    assert.deepEqual(activated, {
      __proto__: null,
      binDir,
      version: '12.23.0',
    })
  })
})

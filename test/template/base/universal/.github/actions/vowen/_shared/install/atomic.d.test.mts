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
  installToolAtomically as InstallToolAtomicallyDecl,
  validateToolExecutable as ValidateToolExecutableDecl,
} from '../../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install/atomic.d.mts'
import {
  installToolAtomically,
  validateToolExecutable,
} from '../../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install/atomic.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install/atomic.d.mts',
    import.meta.url,
  ),
)

describe('atomic.d.mts', () => {
  it('declares validateToolExecutable and installToolAtomically matching atomic.mjs', async t => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export function validateToolExecutable(directory: string, executable: string): void',
      'export function installToolAtomically(options: {',
      'destination: string',
      'executable: string',
      'install: (directory: string) => Promise<number>',
      '}): Promise<number>',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedValidate: typeof ValidateToolExecutableDecl =
      validateToolExecutable
    const typedInstallAtomically: typeof InstallToolAtomicallyDecl =
      installToolAtomically

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-atomic-decl-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const destination = path.join(dir, 'tool')
    const exitCode = await typedInstallAtomically({
      destination,
      executable: 'bin/cli',
      install: async staging => {
        const binDir = path.join(staging, 'bin')
        mkdirSync(binDir, { recursive: true })
        const exePath = path.join(binDir, 'cli')
        writeFileSync(exePath, '#!/bin/sh\nexit 0\n')
        chmodSync(exePath, 0o755)
        return 0
      },
    })
    assert.equal(exitCode, 0)
    typedValidate(destination, 'bin/cli')
  })
})

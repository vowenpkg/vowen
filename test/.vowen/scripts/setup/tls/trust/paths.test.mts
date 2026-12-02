import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import { getTlsTrustPaths } from '../../../../../../.vowen/scripts/setup/tls/trust/paths.mts'

function withShellEnv(
  t: { after: (fn: () => void) => void },
  shell: string | undefined,
): void {
  const hadShell = 'SHELL' in process.env
  const previousShell = process.env['SHELL']
  t.after(() => {
    if (hadShell) {
      process.env['SHELL'] = previousShell
    } else {
      delete process.env['SHELL']
    }
  })
  if (shell === undefined) {
    delete process.env['SHELL']
  } else {
    process.env['SHELL'] = shell
  }
}

describe('getTlsTrustPaths', () => {
  it('resolves managed trust paths under the provided homeDir for zsh', t => {
    withShellEnv(t, '/bin/zsh')
    const homeDir = path.join(os.tmpdir(), 'vowen-tls-home')
    const trustDirectory = path.join(homeDir, '.vowen', 'tls-trust')

    assert.deepEqual(getTlsTrustPaths({ homeDir }), {
      bundlePath: path.join(trustDirectory, 'ca-bundle.pem'),
      emptyDirectoryPath: path.join(trustDirectory, 'disabled-ca-dir'),
      rcPath: path.join(homeDir, '.zshenv'),
      statePath: path.join(trustDirectory, 'state.json'),
      trustDirectory,
    })
  })

  it('picks .bashrc for bash and undefined rcPath for unsupported or unset shells', t => {
    const homeDir = path.join(os.tmpdir(), 'vowen-tls-home')

    withShellEnv(t, '/usr/bin/bash')
    assert.equal(
      getTlsTrustPaths({ homeDir }).rcPath,
      path.join(homeDir, '.bashrc'),
    )

    withShellEnv(t, '/usr/local/bin/fish')
    assert.equal(getTlsTrustPaths({ homeDir }).rcPath, undefined)

    withShellEnv(t, undefined)
    assert.equal(getTlsTrustPaths({ homeDir }).rcPath, undefined)
  })

  it('defaults homeDir to os.homedir()', t => {
    const fakeHome = path.join(os.tmpdir(), 'vowen-mocked-homedir')
    t.mock.method(os, 'homedir', () => fakeHome)
    withShellEnv(t, '/bin/zsh')

    const result = getTlsTrustPaths()
    assert.equal(
      result.trustDirectory,
      path.join(fakeHome, '.vowen', 'tls-trust'),
    )
    assert.equal(result.rcPath, path.join(fakeHome, '.zshenv'))
  })
})

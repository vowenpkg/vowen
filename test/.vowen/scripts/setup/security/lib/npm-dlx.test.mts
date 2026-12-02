import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  NpmDlxUnavailableError,
  downloadNpmPackage,
} from '../../../../../../.vowen/scripts/setup/security/lib/npm-dlx.mts'

describe('npm-dlx.mts', () => {
  it('constructs NpmDlxUnavailableError with expected name and message', () => {
    const error = new NpmDlxUnavailableError()
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'NpmDlxUnavailableError')
    assert.match(error.message, /NPM DLX installation is unavailable/u)
  })

  it('downloadNpmPackage fails closed with NpmDlxUnavailableError', async () => {
    await assert.rejects(
      () =>
        downloadNpmPackage({
          binaryName: 'example',
          hash: 'sha512-abc',
          spec: 'example@1.0.0',
        }),
      error => {
        assert.ok(error instanceof NpmDlxUnavailableError)
        return true
      },
    )
  })
})

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { describe } from 'node:test'

import {
  scopeLocalCiGitShim,
  scopeLocalCiGitShimFile,
  validateLocalCiGitShimModule,
} from '../../../../../../.vowen/scripts/ci/local/git/shim.mts'

const EXPECTED_SHA256 =
  '65fed405fd1699b2f498291faa77120ece3cbe2d20ce8292da00b7bf97627726'

describe('validateLocalCiGitShimModule', () => {
  test('throws when module sha256 does not match the reviewed shim digest', () => {
    assert.throws(
      () => validateLocalCiGitShimModule('console.log("tampered")\n'),
      /Local CI Git shim changed/,
    )
  })

  test('passes when module sha256 matches the expected digest', t => {
    let observedInput: string | undefined
    t.mock.method(crypto, 'createHash', (algorithm: string) => {
      assert.equal(algorithm, 'sha256')
      return {
        update(data: string) {
          observedInput = data
          return this
        },
        digest(encoding: string) {
          assert.equal(encoding, 'hex')
          return EXPECTED_SHA256
        },
      } as unknown as crypto.Hash
    })

    assert.doesNotThrow(() => validateLocalCiGitShimModule('reviewed-module'))
    assert.equal(observedInput, 'reviewed-module')
  })
})

describe('scopeLocalCiGitShim', () => {
  test('rejects shims without a #!/bin/bash header', () => {
    assert.throws(
      () => scopeLocalCiGitShim('#!/bin/sh\necho hi\n'),
      /Local CI Git shim is invalid/,
    )
  })

  test('prepends workspace scoping logic while preserving the original body', () => {
    const scoped = scopeLocalCiGitShim('#!/bin/bash\nexec git.real "$@"\n')
    assert.ok(scoped.startsWith('#!/bin/bash\n'))
    assert.ok(scoped.includes('vowen_git_checkout_remote()'))
    assert.ok(scoped.endsWith('\nexec git.real "$@"\n'))
  })
})

describe('scopeLocalCiGitShimFile', () => {
  test('rewrites directory/git in place with the scoped shim', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-shim-test-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const shimPath = path.join(dir, 'git')
    writeFileSync(shimPath, '#!/bin/bash\nexec git.real "$@"\n', 'utf8')

    scopeLocalCiGitShimFile(dir)

    const updated = readFileSync(shimPath, 'utf8')
    assert.ok(updated.startsWith('#!/bin/bash\n'))
    assert.ok(updated.includes('vowen_git_workspace='))
    assert.ok(updated.endsWith('\nexec git.real "$@"\n'))
  })
})

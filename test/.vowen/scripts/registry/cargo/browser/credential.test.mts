import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { withEnv } from '../../../../../../.vowen/scripts/env/rewire.mts'
import { inspectCratesBrowserCredential } from '../../../../../../.vowen/scripts/registry/cargo/browser/credential.mts'

const VALID_TOKEN = `cio${'a'.repeat(24)}`

function makePackage(name: string) {
  return {
    name,
    version: '0.1.0',
    manifestPath: `/tmp/${name}/Cargo.toml`,
  }
}

test('inspectCratesBrowserCredential returns required when no token is present', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cargo-cred-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const result = await inspectCratesBrowserCredential(dir, {
    crates: async () => [makePackage('zeta'), makePackage('alpha')],
    resolve: async () => undefined,
    list: async () => {
      throw new Error('should not list without token')
    },
  })

  assert.deepEqual(result, {
    state: 'required',
    crates: ['alpha', 'zeta'],
  })
})

test('inspectCratesBrowserCredential rejects malformed tokens with CRATES_CREDENTIAL_INVALID', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cargo-cred-invalid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await assert.rejects(
    () =>
      inspectCratesBrowserCredential(dir, {
        crates: async () => [makePackage('alpha')],
        resolve: async () => 'not-a-cio-token',
        list: async () => [],
      }),
    error => {
      assert.equal(
        (error as { code?: string }).code,
        'CRATES_CREDENTIAL_INVALID',
      )
      return true
    },
  )
})

test('inspectCratesBrowserCredential verifies every crate and returns authenticated', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cargo-cred-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const checked: Array<{ crate: string; token: string }> = []
  const result = await inspectCratesBrowserCredential(dir, {
    crates: async () => [makePackage('beta'), makePackage('alpha')],
    resolve: async () => VALID_TOKEN,
    list: async (crate, token) => {
      checked.push({ crate, token })
      return []
    },
  })

  assert.deepEqual(result, {
    state: 'authenticated',
    crates: ['alpha', 'beta'],
  })
  assert.deepEqual(checked, [
    { crate: 'alpha', token: VALID_TOKEN },
    { crate: 'beta', token: VALID_TOKEN },
  ])
})

test('inspectCratesBrowserCredential treats 401/403 without CARGO_REGISTRY_TOKEN as required', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cargo-cred-401-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  for (const status of [401, 403]) {
    const result = await withEnv({ CARGO_REGISTRY_TOKEN: undefined }, () =>
      inspectCratesBrowserCredential(dir, {
        crates: async () => [makePackage('alpha')],
        resolve: async () => VALID_TOKEN,
        list: async () => {
          throw Object.assign(new Error('unauthorized'), {
            code: 'CRATES_HTTP_ERROR',
            status,
          })
        },
      }),
    )

    assert.deepEqual(result, {
      state: 'required',
      crates: ['alpha'],
    })
  }
})

test('inspectCratesBrowserCredential throws CRATES_CREDENTIAL_UNVERIFIED when CARGO_REGISTRY_TOKEN is set or error is non-auth', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cargo-cred-unverified-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await assert.rejects(
    () =>
      withEnv({ CARGO_REGISTRY_TOKEN: VALID_TOKEN }, () =>
        inspectCratesBrowserCredential(dir, {
          crates: async () => [makePackage('alpha')],
          resolve: async () => VALID_TOKEN,
          list: async () => {
            throw Object.assign(new Error('unauthorized'), {
              code: 'CRATES_HTTP_ERROR',
              status: 401,
            })
          },
        }),
      ),
    error => {
      assert.equal(
        (error as { code?: string }).code,
        'CRATES_CREDENTIAL_UNVERIFIED',
      )
      return true
    },
  )

  await assert.rejects(
    () =>
      withEnv({ CARGO_REGISTRY_TOKEN: undefined }, () =>
        inspectCratesBrowserCredential(dir, {
          crates: async () => [makePackage('alpha')],
          resolve: async () => VALID_TOKEN,
          list: async () => {
            throw Object.assign(new Error('server error'), {
              code: 'CRATES_HTTP_ERROR',
              status: 500,
            })
          },
        }),
      ),
    error => {
      assert.equal(
        (error as { code?: string }).code,
        'CRATES_CREDENTIAL_UNVERIFIED',
      )
      return true
    },
  )

  await assert.rejects(
    () =>
      withEnv({ CARGO_REGISTRY_TOKEN: undefined }, () =>
        inspectCratesBrowserCredential(dir, {
          crates: async () => [makePackage('alpha')],
          resolve: async () => VALID_TOKEN,
          list: async () => {
            throw new Error('network down')
          },
        }),
      ),
    error => {
      assert.equal(
        (error as { code?: string }).code,
        'CRATES_CREDENTIAL_UNVERIFIED',
      )
      return true
    },
  )
})

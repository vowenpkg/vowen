import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TLS_CA_INPUT_KEYS } from '../../../../../../.vowen/scripts/paths/tls-trust.mts'
import {
  hasTlsTrustInputSnapshot,
  selectPersistentTlsInputs,
} from '../../../../../../.vowen/scripts/setup/tls/trust/inputs.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/setup/tls/trust/inputs.mts',
    import.meta.url,
  ),
)

function buildSnapshotEnv(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    VOWEN_TLS_TRUST_INPUTS_VERSION: '1',
  }
  for (const key of TLS_CA_INPUT_KEYS) {
    const value = overrides[key]
    env[`VOWEN_TLS_TRUST_INPUT_${key}`] =
      value === undefined ? '~' : Buffer.from(value, 'utf8').toString('base64')
  }
  return env
}

describe('tls-trust-inputs', () => {
  it('detects snapshot presence only when version equals 1', () => {
    assert.equal(hasTlsTrustInputSnapshot({}), false)
    assert.equal(
      hasTlsTrustInputSnapshot({ VOWEN_TLS_TRUST_INPUTS_VERSION: '2' }),
      false,
    )
    assert.equal(
      hasTlsTrustInputSnapshot({ VOWEN_TLS_TRUST_INPUTS_VERSION: '1' }),
      true,
    )
  })

  it('returns a shallow copy when no snapshot version is present', () => {
    const env: NodeJS.ProcessEnv = {
      SSL_CERT_FILE: '/tmp/custom.pem',
      OTHER: 'keep',
    }
    const selected = selectPersistentTlsInputs(env)
    assert.deepEqual(selected, env)
    assert.notEqual(selected, env)
  })

  it('rejects unsupported snapshot versions, missing keys, and invalid base64', () => {
    assert.throws(
      () => selectPersistentTlsInputs({ VOWEN_TLS_TRUST_INPUTS_VERSION: '9' }),
      /snapshot version is unsupported/,
    )

    const missingKeyEnv = buildSnapshotEnv()
    delete missingKeyEnv['VOWEN_TLS_TRUST_INPUT_CURL_CA_BUNDLE']
    assert.throws(
      () => selectPersistentTlsInputs(missingKeyEnv),
      /snapshot is missing CURL_CA_BUNDLE/,
    )

    const invalidBase64Env = buildSnapshotEnv()
    invalidBase64Env['VOWEN_TLS_TRUST_INPUT_SSL_CERT_FILE'] =
      'not-valid-base64!'
    assert.throws(
      () => selectPersistentTlsInputs(invalidBase64Env),
      /snapshot for SSL_CERT_FILE is invalid/,
    )
  })

  it('restores encoded inputs and deletes absent (~) keys', () => {
    const env: NodeJS.ProcessEnv = {
      ...buildSnapshotEnv({
        SSL_CERT_FILE: '/etc/ssl/cert.pem',
        NODE_EXTRA_CA_CERTS: '/tmp/extra-ca.pem',
      }),
      CURL_CA_BUNDLE: '/tmp/should-be-removed.pem',
      SSL_CERT_FILE: '/tmp/overwritten.pem',
      UNRELATED_VAR: 'preserved',
    }

    const selected = selectPersistentTlsInputs(env)
    assert.equal(selected['SSL_CERT_FILE'], '/etc/ssl/cert.pem')
    assert.equal(selected['NODE_EXTRA_CA_CERTS'], '/tmp/extra-ca.pem')
    assert.equal('CURL_CA_BUNDLE' in selected, false)
    assert.equal(selected['UNRELATED_VAR'], 'preserved')
  })

  it('captures TLS inputs and prints usage error on invalid CLI invocation', () => {
    const captureResult = spawnSync(
      process.execPath,
      [scriptPath, '--capture'],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'] ?? '',
          SSL_CERT_FILE: '/tmp/initial-ca.pem',
          GIT_SSL_CAPATH: '/tmp/empty-ca',
        },
      },
    )
    assert.equal(captureResult.status, 0)
    const capturedEnv: NodeJS.ProcessEnv = {}
    for (const line of captureResult.stdout.trim().split('\n')) {
      const idx = line.indexOf('=')
      assert.ok(idx > 0)
      capturedEnv[line.slice(0, idx)] = line.slice(idx + 1)
    }
    assert.equal(hasTlsTrustInputSnapshot(capturedEnv), true)
    const restored = selectPersistentTlsInputs({
      ...capturedEnv,
      SSL_CERT_FILE: '/tmp/mutated.pem',
      CURL_CA_BUNDLE: '/tmp/injected.pem',
    })
    assert.equal(restored['SSL_CERT_FILE'], '/tmp/initial-ca.pem')
    assert.equal(restored['GIT_SSL_CAPATH'], '/tmp/empty-ca')
    assert.equal('CURL_CA_BUNDLE' in restored, false)

    const badArgsResult = spawnSync(process.execPath, [scriptPath, '--bad'], {
      encoding: 'utf8',
    })
    assert.equal(badArgsResult.status, 2)
    assert.equal(
      badArgsResult.stderr,
      'Usage: tls-trust-inputs.mts --capture\n',
    )

    const noArgsResult = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
    })
    assert.equal(noArgsResult.status, 2)
    assert.equal(noArgsResult.stderr, 'Usage: tls-trust-inputs.mts --capture\n')
  })

  it('handles missing argv[1] path gracefully when imported as a module', () => {
    const scriptUrl = pathToFileURL(scriptPath).href
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `process.argv[1] = '/nonexistent-vowen-entrypoint-path'; const mod = await import(${JSON.stringify(scriptUrl)}); process.stdout.write(String(mod.hasTlsTrustInputSnapshot({})));`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 0)
    assert.equal(result.stdout, 'false')
  })
})

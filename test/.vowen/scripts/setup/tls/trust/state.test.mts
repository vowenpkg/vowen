import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  getTlsTrustBundlePath,
  getTlsTrustDisabledCaDirectoryPath,
  getTlsTrustLegacyEmptyDirectoryPath,
} from '../../../../../../.vowen/scripts/paths/tls-trust.mts'
import { CA_SOURCE_KEYS } from '../../../../../../.vowen/scripts/setup/tls/trust/bundles.mts'
import {
  appendTlsNodeOption,
  inheritedTlsExecArgv,
  readTlsTrustState,
  TLS_TRUST_STATE_VERSION,
  tlsTrustFinding,
} from '../../../../../../.vowen/scripts/setup/tls/trust/state.mts'

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-tls-state-',
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix), { mode: 0o700 })
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function validBundlePaths(trustDir: string): Record<string, string> {
  const bundlePaths: Record<string, string> = {}
  for (const key of CA_SOURCE_KEYS) {
    bundlePaths[key] = getTlsTrustBundlePath(trustDir, key)
  }
  return bundlePaths
}

describe('tls-trust-state', () => {
  it('parses inheritedTlsExecArgv safely for valid, invalid, and non-string arrays', () => {
    assert.deepEqual(inheritedTlsExecArgv({}), [])
    assert.deepEqual(
      inheritedTlsExecArgv({
        VOWEN_TLS_PARENT_EXEC_ARGV: '["--use-openssl-ca","--no-warnings"]',
      }),
      ['--use-openssl-ca', '--no-warnings'],
    )
    assert.deepEqual(
      inheritedTlsExecArgv({ VOWEN_TLS_PARENT_EXEC_ARGV: '{bad-json' }),
      [],
    )
    assert.deepEqual(
      inheritedTlsExecArgv({ VOWEN_TLS_PARENT_EXEC_ARGV: '{"a":1}' }),
      [],
    )
    assert.deepEqual(
      inheritedTlsExecArgv({ VOWEN_TLS_PARENT_EXEC_ARGV: '["--ok", 42]' }),
      [],
    )
  })

  it('reads valid current and legacy tls trust state files', async t => {
    const trustDir = makeTempDir(t)
    const statePath = path.join(trustDir, 'state.json')
    const bundlePaths = validBundlePaths(trustDir)

    const currentState = {
      version: TLS_TRUST_STATE_VERSION,
      bundlePaths,
      emptyDirectoryPath: getTlsTrustDisabledCaDirectoryPath(trustDir),
      sources: [],
    }
    writeFileSync(statePath, JSON.stringify(currentState), { mode: 0o600 })
    assert.deepEqual(await readTlsTrustState(statePath, trustDir), currentState)

    const legacyState = {
      version: TLS_TRUST_STATE_VERSION,
      bundlePaths,
      emptyDirectoryPath: getTlsTrustLegacyEmptyDirectoryPath(trustDir),
      sources: [],
    }
    writeFileSync(statePath, JSON.stringify(legacyState), { mode: 0o600 })
    assert.deepEqual(await readTlsTrustState(statePath, trustDir), legacyState)
  })

  it('returns undefined for missing, unsafe, malformed, or mismatched state files', async t => {
    const trustDir = makeTempDir(t)
    const statePath = path.join(trustDir, 'state.json')

    // Missing file
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Directory instead of file
    const dirState = path.join(trustDir, 'dir-state')
    mkdirSync(dirState, { mode: 0o700 })
    assert.equal(await readTlsTrustState(dirState, trustDir), undefined)

    // Symlink
    const realState = path.join(trustDir, 'real-state.json')
    const valid = {
      version: TLS_TRUST_STATE_VERSION,
      bundlePaths: validBundlePaths(trustDir),
      emptyDirectoryPath: getTlsTrustDisabledCaDirectoryPath(trustDir),
      sources: [],
    }
    writeFileSync(realState, JSON.stringify(valid), { mode: 0o600 })
    const linkState = path.join(trustDir, 'link-state.json')
    symlinkSync(realState, linkState)
    assert.equal(await readTlsTrustState(linkState, trustDir), undefined)

    // Non-private permissions
    if (process.platform !== 'win32') {
      const publicState = path.join(trustDir, 'public-state.json')
      writeFileSync(publicState, JSON.stringify(valid), { mode: 0o644 })
      chmodSync(publicState, 0o644)
      assert.equal(await readTlsTrustState(publicState, trustDir), undefined)
    }

    // Invalid JSON
    writeFileSync(statePath, '{not-json', { mode: 0o600 })
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Wrong version
    writeFileSync(statePath, JSON.stringify({ ...valid, version: 1 }), {
      mode: 0o600,
    })
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Non-object bundlePaths
    writeFileSync(statePath, JSON.stringify({ ...valid, bundlePaths: null }), {
      mode: 0o600,
    })
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Invalid emptyDirectoryPath
    writeFileSync(
      statePath,
      JSON.stringify({ ...valid, emptyDirectoryPath: '/tmp/other' }),
      { mode: 0o600 },
    )
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Non-array sources
    writeFileSync(statePath, JSON.stringify({ ...valid, sources: 'bad' }), {
      mode: 0o600,
    })
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Missing required CA_SOURCE_KEYS entry
    const missingKey = { ...valid.bundlePaths }
    delete missingKey['SSL_CERT_FILE']
    writeFileSync(
      statePath,
      JSON.stringify({ ...valid, bundlePaths: missingKey }),
      { mode: 0o600 },
    )
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Unknown extra key in bundlePaths
    writeFileSync(
      statePath,
      JSON.stringify({
        ...valid,
        bundlePaths: {
          ...valid.bundlePaths,
          UNKNOWN_KEY: path.join(trustDir, 'unknown.pem'),
        },
      }),
      { mode: 0o600 },
    )
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)

    // Bundle path outside trustDirectory
    writeFileSync(
      statePath,
      JSON.stringify({
        ...valid,
        bundlePaths: {
          ...valid.bundlePaths,
          SSL_CERT_FILE: '/tmp/outside/ca-bundle.pem',
        },
      }),
      { mode: 0o600 },
    )
    assert.equal(await readTlsTrustState(statePath, trustDir), undefined)
  })

  it('appends NODE_OPTIONS without duplicating an existing option', () => {
    assert.equal(
      appendTlsNodeOption(undefined, '--use-openssl-ca'),
      '--use-openssl-ca',
    )
    assert.equal(
      appendTlsNodeOption('   ', '--use-openssl-ca'),
      '--use-openssl-ca',
    )
    assert.equal(
      appendTlsNodeOption('--max-old-space-size=4096', '--use-openssl-ca'),
      '--max-old-space-size=4096 --use-openssl-ca',
    )
    assert.equal(
      appendTlsNodeOption(
        '  --max-old-space-size=4096 --use-openssl-ca  ',
        '--use-openssl-ca',
      ),
      '--max-old-space-size=4096 --use-openssl-ca',
    )
  })

  it('builds repair and review findings', () => {
    const repair = tlsTrustFinding(
      'Missing bundle',
      '/tmp/bundle.pem',
      'repair',
    )
    assert.equal(repair.fixable, true)
    assert.match(repair.fix, /setup:tls/u)
    assert.equal(repair.saw, 'Missing bundle')
    assert.equal(repair.where, '/tmp/bundle.pem')

    const review = tlsTrustFinding('Bad env', 'SSL_CERT_DIR', 'review')
    assert.equal(review.fixable, false)
    assert.match(review.fix, /environment conflict/u)
    assert.equal(review.saw, 'Bad env')
    assert.equal(review.where, 'SSL_CERT_DIR')
  })
})

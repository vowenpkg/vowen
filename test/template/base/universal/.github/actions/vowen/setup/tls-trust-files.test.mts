import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readTlsPlatformRoots } from '../../../../../../../../.vowen/scripts/process/tls-platform-roots.mts'
import { filterTlsCertificates } from '../../../../../../../../.vowen/scripts/process/tls-policy.mts'
import {
  readTlsBootstrapCaFile,
  validateTlsBootstrapSources,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/tls-trust-files.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(
    path.join(realpathSync(os.tmpdir()), 'vowen-tls-files-'),
    {
      mode: 0o700,
    },
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

test('readTlsBootstrapCaFile reads a regular file within size limit', async t => {
  const dir = makeTempDir(t)
  const file = path.join(dir, 'ca.pem')
  writeFileSync(file, 'hello-ca\n', { mode: 0o600 })

  const content = await readTlsBootstrapCaFile(file)
  assert.equal(content, 'hello-ca\n')
})

test('readTlsBootstrapCaFile returns undefined for missing file only when optional is true', async t => {
  const dir = makeTempDir(t)
  const missing = path.join(dir, 'missing.pem')

  assert.equal(await readTlsBootstrapCaFile(missing, true), undefined)
  await assert.rejects(
    () => readTlsBootstrapCaFile(missing, false),
    /TLS trust source is unreadable:/,
  )
})

test('readTlsBootstrapCaFile rejects non-ENOENT open errors even when optional is true', async t => {
  const dir = makeTempDir(t)
  const nonDirParent = path.join(dir, 'file')
  writeFileSync(nonDirParent, 'x', { mode: 0o600 })
  const invalidPath = path.join(nonDirParent, 'child.pem')

  await assert.rejects(
    () => readTlsBootstrapCaFile(invalidPath, true),
    /TLS trust source is unreadable:/,
  )
})

test('readTlsBootstrapCaFile rejects directories and files exceeding 4 MiB', async t => {
  const dir = makeTempDir(t)
  const subdir = path.join(dir, 'subdir')
  mkdirSync(subdir, { mode: 0o700 })

  await assert.rejects(
    () => readTlsBootstrapCaFile(subdir),
    /TLS trust source is not a regular file:/,
  )

  const huge = path.join(dir, 'huge.pem')
  writeFileSync(huge, Buffer.alloc(4_194_305, 0x41), { mode: 0o600 })
  await assert.rejects(
    () => readTlsBootstrapCaFile(huge),
    /TLS trust source exceeds 4 MiB:/,
  )
})

test('validateTlsBootstrapSources validates matching, missing, and changed file sources', async t => {
  const dir = makeTempDir(t)
  const file = path.join(dir, 'ca.pem')
  const missing = path.join(dir, 'absent.pem')
  writeFileSync(file, 'ca-body\n', { mode: 0o600 })

  await validateTlsBootstrapSources([
    { key: 'SSL_CERT_FILE', path: file, sha256: sha256('ca-body\n') },
    { key: 'NODE_EXTRA_CA_CERTS', path: missing, sha256: 'missing' },
  ])

  await assert.rejects(
    () =>
      validateTlsBootstrapSources([
        { key: 'SSL_CERT_FILE', path: file, sha256: sha256('different\n') },
      ]),
    /TLS trust input changed:/,
  )

  await assert.rejects(
    () =>
      validateTlsBootstrapSources([
        { key: 'NODE_EXTRA_CA_CERTS', path: file, sha256: 'missing' },
      ]),
    /TLS trust input changed:/,
  )
})

test('validateTlsBootstrapSources validates node-bundled and node-system platform roots', async () => {
  const bundledFiltered = filterTlsCertificates(
    await readTlsPlatformRoots('bundled'),
    {
      requireNonEmpty: false,
      skipNonCa: true,
    },
  ).pem

  const systemEnvironment = { SSL_CERT_FILE: null, SSL_CERT_DIR: null }
  const systemFiltered = filterTlsCertificates(
    await readTlsPlatformRoots('system', { environment: systemEnvironment }),
    {
      requireNonEmpty: false,
      skipNonCa: true,
    },
  ).pem

  await validateTlsBootstrapSources([
    { key: 'node-bundled', path: '', sha256: sha256(bundledFiltered) },
    {
      key: 'node-system',
      path: '',
      sha256: sha256(systemFiltered),
      environment: systemEnvironment,
    },
  ])

  await assert.rejects(
    () =>
      validateTlsBootstrapSources([
        { key: 'node-system', path: '', sha256: sha256(systemFiltered) },
      ]),
    /Original system CA environment is missing; rerun the setup action\./,
  )

  await assert.rejects(
    () =>
      validateTlsBootstrapSources([
        { key: 'node-bundled', path: '', sha256: '0'.repeat(64) },
      ]),
    /Node platform CA trust changed; rerun the setup action\./,
  )
})

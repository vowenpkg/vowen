import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  installShellBlock,
  managedShellBlock,
} from '../../../../../../.vowen/scripts/setup/tls/trust/shell.mts'

function makeTempDir(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-tls-shell-',
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix), { mode: 0o700 })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('tls-trust-shell', () => {
  it('builds a quoted managed shell block with NODE_OPTIONS guard', () => {
    const block = managedShellBlock("/tmp/bob's/empty-dir", {
      SSL_CERT_FILE: "/tmp/bob's/ca-bundle.pem",
      NODE_EXTRA_CA_CERTS: '/tmp/trust/node-extra.pem',
    })

    assert.match(block, /^# BEGIN vowen-security TLS trust \(managed\)\n/u)
    assert.match(block, /export SSL_CERT_DIR='\/tmp\/bob'\\''s\/empty-dir'/u)
    assert.match(block, /export GIT_SSL_CAPATH='\/tmp\/bob'\\''s\/empty-dir'/u)
    assert.match(
      block,
      /export SSL_CERT_FILE='\/tmp\/bob'\\''s\/ca-bundle\.pem'/u,
    )
    assert.match(
      block,
      /export NODE_EXTRA_CA_CERTS='\/tmp\/trust\/node-extra\.pem'/u,
    )
    assert.match(block, /--use-openssl-ca/u)
    assert.match(block, /\n# END vowen-security TLS trust$/u)
  })

  it('inserts into a missing file, detects unchanged, and updates modified block', async t => {
    const dir = makeTempDir(t)
    const rcPath = path.join(dir, '.zshenv')
    const blockV1 = managedShellBlock('/tmp/empty1', {
      SSL_CERT_FILE: '/tmp/bundle1.pem',
    })
    const blockV2 = managedShellBlock('/tmp/empty2', {
      SSL_CERT_FILE: '/tmp/bundle2.pem',
    })

    assert.equal(await installShellBlock(rcPath, blockV1), 'inserted')
    assert.equal(readFileSync(rcPath, 'utf8'), `${blockV1}\n`)
    if (process.platform !== 'win32') {
      assert.equal(statSync(rcPath).mode & 0o777, 0o600)
    }

    assert.equal(await installShellBlock(rcPath, blockV1), 'unchanged')

    writeFileSync(rcPath, `export BEFORE=1\n${blockV1}\nexport AFTER=2\n`, {
      mode: 0o644,
    })
    if (process.platform !== 'win32') {
      chmodSync(rcPath, 0o644)
    }

    assert.equal(await installShellBlock(rcPath, blockV2), 'updated')
    assert.equal(
      readFileSync(rcPath, 'utf8'),
      `export BEFORE=1\n${blockV2}\nexport AFTER=2\n`,
    )
    if (process.platform !== 'win32') {
      assert.equal(statSync(rcPath).mode & 0o777, 0o644)
    }
  })

  it('handles existing files with single trailing newline or double trailing newline', async t => {
    const dir = makeTempDir(t)
    const block = managedShellBlock('/tmp/empty', {
      SSL_CERT_FILE: '/tmp/bundle.pem',
    })

    const singleNewline = path.join(dir, '.bashrc-single')
    writeFileSync(singleNewline, 'export FOO=1\n', 'utf8')
    assert.equal(await installShellBlock(singleNewline, block), 'inserted')
    assert.equal(
      readFileSync(singleNewline, 'utf8'),
      `export FOO=1\n\n${block}\n`,
    )

    const doubleNewline = path.join(dir, '.bashrc-double')
    writeFileSync(doubleNewline, 'export FOO=1\n\n', 'utf8')
    assert.equal(await installShellBlock(doubleNewline, block), 'inserted')
    assert.equal(
      readFileSync(doubleNewline, 'utf8'),
      `export FOO=1\n\n${block}\n`,
    )
  })

  it('rejects non-regular files, symlinks, and propagates non-ENOENT errors', async t => {
    const dir = makeTempDir(t)
    const block = managedShellBlock('/tmp/empty', {
      SSL_CERT_FILE: '/tmp/bundle.pem',
    })

    const subDir = path.join(dir, 'dir-as-rc')
    mkdirSync(subDir, { mode: 0o700 })
    await assert.rejects(
      () => installShellBlock(subDir, block),
      /TLS trust shell file must be a regular file/u,
    )

    const target = path.join(dir, 'target.rc')
    writeFileSync(target, 'export X=1\n', 'utf8')
    const symlinkRc = path.join(dir, '.zshenv-link')
    symlinkSync(target, symlinkRc)
    await assert.rejects(
      () => installShellBlock(symlinkRc, block),
      /TLS trust shell file must be a regular file/u,
    )

    const regularFile = path.join(dir, 'not-a-directory')
    writeFileSync(regularFile, 'x', 'utf8')
    await assert.rejects(
      () => installShellBlock(path.join(regularFile, '.zshenv'), block),
      (error: unknown) =>
        error instanceof Error && 'code' in error && error.code === 'ENOTDIR',
    )
  })
})

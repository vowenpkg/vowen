import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import {
  classifyCommitSignatures,
  parseAllowedSignerFingerprints,
  readAllowedSignerFingerprints,
  scanSignedCommits,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/push/signatures.mts'

function makeSshKeyBlob(keyType: string, payload: Buffer): string {
  const typeBuf = Buffer.from(keyType, 'utf8')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(typeBuf.length, 0)
  return Buffer.concat([lenBuf, typeBuf, payload]).toString('base64')
}

function sshFingerprint(keyType: string, payload: Buffer): string {
  const raw = Buffer.from(makeSshKeyBlob(keyType, payload), 'base64')
  const digest = crypto.createHash('sha256').update(raw).digest('base64')
  return `SHA256:${digest.replace(/=+$/u, '')}`
}

test('parseAllowedSignerFingerprints parses valid SSH keys and skips comments and invalid entries', () => {
  const payloadA = Buffer.from('key-material-alpha')
  const payloadB = Buffer.from('key-material-beta')
  const blobA = makeSshKeyBlob('ssh-ed25519', payloadA)
  const blobB = makeSshKeyBlob('ecdsa-sha2-nistp256', payloadB)

  const zeroTypeLenBlob = Buffer.from([0, 0, 0, 0, 1, 2]).toString('base64')
  const oversizeLenBlob = (() => {
    const buf = Buffer.alloc(8)
    buf.writeUInt32BE(99, 0)
    return buf.toString('base64')
  })()
  const mismatchedTypeBlob = makeSshKeyBlob('ssh-rsa', Buffer.from('abcd'))
  const shortBlob = Buffer.from([1, 2]).toString('base64')

  const contents = [
    '',
    '  # comment line',
    'malformed-line-without-key',
    `user@example.com ssh-ed25519 AA= non-canonical-padding`,
    `user@example.com ssh-ed25519 ${shortBlob}`,
    `user@example.com ssh-ed25519 ${zeroTypeLenBlob}`,
    `user@example.com ssh-ed25519 ${oversizeLenBlob}`,
    `user@example.com ssh-ed25519 ${mismatchedTypeBlob}`,
    `alice@example.com namespaces="git" ssh-ed25519 ${blobA} optional comment`,
    `bob@example.com cert-authority,namespaces="git" ecdsa-sha2-nistp256 ${blobB}`,
  ].join('\n')

  const result = parseAllowedSignerFingerprints(contents)
  assert.deepEqual(
    result,
    new Set([
      sshFingerprint('ssh-ed25519', payloadA),
      sshFingerprint('ecdsa-sha2-nistp256', payloadB),
    ]),
  )
})

test('classifyCommitSignatures categorizes unsigned, unauthorized, valid, and malformed lines', () => {
  const allowed = new Set(['SHA256:allowedKey1234567890'])
  const verdict = classifyCommitSignatures(
    [
      'badline',
      '1111111 N ',
      '2222222 B SHA256:whatever',
      '3333333 G SHA256:allowedKey1234567890',
      '4444444 U SHA256:evilKey1234567890',
      '5555555 G gpg-key-id',
    ],
    allowed,
  )
  assert.deepEqual(verdict, {
    unsigned: ['1111111', '2222222'],
    unauthorized: ['4444444 (signed by SHA256:evilKey12…)'],
  })
})

test('readAllowedSignerFingerprints handles git config states, tilde expansion, missing files, and read errors', t => {
  const previousCwd = process.cwd()
  const previousHome = process.env['HOME']
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sig-config-'))
  t.after(() => {
    process.chdir(previousCwd)
    if (previousHome === undefined) {
      delete process.env['HOME']
    } else {
      process.env['HOME'] = previousHome
    }
    rmSync(dir, { recursive: true, force: true })
  })

  const repo = path.join(dir, 'repo')
  const homeDir = path.join(dir, 'home')
  mkdirSync(repo, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' })
  process.chdir(repo)
  process.env['HOME'] = homeDir

  assert.equal(readAllowedSignerFingerprints().size, 0)

  execFileSync('git', ['config', 'gpg.format', 'ssh'], {
    cwd: repo,
    stdio: 'ignore',
  })
  assert.equal(readAllowedSignerFingerprints().size, 0)

  execFileSync(
    'git',
    ['config', 'gpg.ssh.allowedSignersFile', '~/missing_signers'],
    { cwd: repo, stdio: 'ignore' },
  )
  assert.equal(readAllowedSignerFingerprints().size, 0)

  delete process.env['HOME']
  assert.equal(readAllowedSignerFingerprints().size, 0)
  process.env['HOME'] = homeDir

  const payload = Buffer.from('configured-key')
  const signersFile = path.join(homeDir, 'allowed_signers')
  writeFileSync(
    signersFile,
    `dev@example.com ssh-ed25519 ${makeSshKeyBlob('ssh-ed25519', payload)}\n`,
  )
  execFileSync(
    'git',
    ['config', 'gpg.ssh.allowedSignersFile', '~/allowed_signers'],
    { cwd: repo, stdio: 'ignore' },
  )
  assert.deepEqual(
    readAllowedSignerFingerprints(),
    new Set([sshFingerprint('ssh-ed25519', payload)]),
  )

  execFileSync('git', ['config', 'gpg.ssh.allowedSignersFile', homeDir], {
    cwd: repo,
    stdio: 'ignore',
  })
  assert.equal(readAllowedSignerFingerprints().size, 0)
})

test('scanSignedCommits ignores non-protected refs, passes empty range, and reports >5 unsigned commits', t => {
  const previousCwd = process.cwd()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sig-scan-'))
  t.after(() => {
    process.chdir(previousCwd)
    rmSync(dir, { recursive: true, force: true })
  })

  const errors: string[] = []
  t.mock.method(console, 'error', (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  })

  assert.equal(scanSignedCommits('HEAD~1..HEAD', 'refs/heads/feature/x'), 0)

  const repo = path.join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], {
    cwd: repo,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: repo,
    stdio: 'ignore',
  })
  for (let i = 0; i < 7; i += 1) {
    execFileSync(
      'git',
      ['-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', `c${i}`],
      { cwd: repo, stdio: 'ignore' },
    )
  }

  process.chdir(repo)
  assert.equal(scanSignedCommits('HEAD..HEAD', 'refs/heads/main'), 0)

  const count = scanSignedCommits('HEAD~6..HEAD', 'refs/heads/main')
  assert.equal(count, 6)
  assert.equal(
    errors.some(line => line.includes('... and 1 more')),
    true,
  )
})

test('scanSignedCommits reports unauthorized SSH signer commits on protected refs', t => {
  const previousPath = process.env['PATH']
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sig-unauth-'))
  t.after(() => {
    if (previousPath === undefined) {
      delete process.env['PATH']
    } else {
      process.env['PATH'] = previousPath
    }
    rmSync(dir, { recursive: true, force: true })
  })

  const errors: string[] = []
  t.mock.method(console, 'error', (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  })

  const signersFile = path.join(dir, 'allowed_signers')
  const allowedBlob = makeSshKeyBlob('ssh-ed25519', Buffer.from('trusted'))
  writeFileSync(signersFile, `dev@example.com ssh-ed25519 ${allowedBlob}\n`)

  const binDir = path.join(dir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const fakeGit = path.join(binDir, 'git')
  writeFileSync(
    fakeGit,
    [
      `#!${process.execPath}`,
      'const args = process.argv.slice(2)',
      'if (args[0] === "config" && args[2] === "gpg.format") {',
      '  process.stdout.write("ssh\\n")',
      '} else if (args[0] === "config" && args[2] === "gpg.ssh.allowedSignersFile") {',
      `  process.stdout.write(${JSON.stringify(`${signersFile}\n`)})`,
      '} else if (args[0] === "log" && args[1]?.startsWith("--format=")) {',
      '  process.stdout.write("deadbeef12345678 G SHA256:untrustedSignerFingerprint\\n")',
      '}',
    ].join('\n'),
  )
  chmodSync(fakeGit, 0o755)
  process.env['PATH'] = `${binDir}${path.delimiter}${previousPath ?? ''}`

  const count = scanSignedCommits('origin/master..HEAD', 'refs/heads/master')
  assert.equal(count, 1)
  assert.equal(
    errors.some(
      line =>
        line.includes('not in gpg.ssh.allowedSignersFile'.toLowerCase()) ||
        line.includes('NOT in gpg.ssh.allowedSignersFile'),
    ),
    true,
  )
})

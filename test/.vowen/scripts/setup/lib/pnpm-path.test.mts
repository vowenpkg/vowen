import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  activateManagedPnpm,
  persistZshActivation,
  prioritizeManagedBin,
  probePnpmVersion,
  readCanonicalPin,
  recoverableError,
  verifyManagedPnpm,
} from '../../../../../.vowen/scripts/setup/lib/pnpm-path.mts'

function temporaryDirectory(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-path-test-'))
}

function writeExecutable(
  file: string,
  version = '12.23.0',
  exitCode = 0,
): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' '${version}'\nexit ${exitCode}\n`,
  )
  chmodSync(file, 0o755)
}

test('prioritizeManagedBin prepends once and preserves remaining PATH order', () => {
  assert.equal(
    prioritizeManagedBin('/usr/bin:/custom/bin:/usr/bin', {
      binDir: '/custom/bin',
    }),
    '/custom/bin:/usr/bin:/usr/bin',
  )
})

test('readCanonicalPin reads an exact pin and rejects invalid manifests', () => {
  const directory = temporaryDirectory()
  try {
    const manifest = path.join(directory, 'tools.json')
    writeFileSync(manifest, '{"tools":{"pnpm":{"version":"12.23.0"}}}')
    assert.equal(readCanonicalPin(manifest), '12.23.0')
    writeFileSync(manifest, '{"tools":{"pnpm":{"version":"latest"}}}')
    assert.throws(() => readCanonicalPin(manifest), /no exact pnpm pin/u)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('probePnpmVersion handles absent, successful, and failed probes', () => {
  const directory = temporaryDirectory()
  try {
    const executable = path.join(directory, 'pnpm')
    const probe = {
      file: executable,
      args: ['--version'],
      shell: false,
      timeout: 5000,
    }
    assert.equal(probePnpmVersion(probe, {}), undefined)
    writeExecutable(executable)
    assert.equal(probePnpmVersion(probe, {}), '12.23.0')
    writeExecutable(executable, 'failed', 1)
    assert.equal(probePnpmVersion(probe, {}), undefined)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('verifyManagedPnpm validates both the managed binary and wrapper', () => {
  const directory = temporaryDirectory()
  try {
    const rackDir = path.join(directory, 'rack')
    const binDir = path.join(directory, 'bin')
    const manifest = path.join(directory, 'tools.json')
    writeFileSync(manifest, '{"tools":{"pnpm":{"version":"12.23.0"}}}')
    writeExecutable(path.join(rackDir, 'pnpm'))
    writeExecutable(path.join(binDir, 'pnpm'))
    assert.equal(
      verifyManagedPnpm({ manifest, rackDir }, 'linux', {}, binDir),
      '12.23.0',
    )
    writeExecutable(path.join(binDir, 'pnpm'), '12.0.0')
    assert.throws(
      () => verifyManagedPnpm({ manifest, rackDir }, 'linux', {}, binDir),
      (error: NodeJS.ErrnoException) =>
        error.code === 'ERR_MANAGED_PNPM_SETUP_REQUIRED',
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('persistZshActivation writes an idempotent managed PATH block', () => {
  const directory = temporaryDirectory()
  try {
    persistZshActivation({ home: directory }, {})
    const file = path.join(directory, '.zshrc')
    const first = readFileSync(file, 'utf8')
    assert.match(first, /# Vowen managed pnpm PATH/u)
    persistZshActivation({ home: directory }, {})
    assert.equal(readFileSync(file, 'utf8'), first)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('activateManagedPnpm skips CI and activates verified managed tools', () => {
  assert.equal(activateManagedPnpm({ ci: true }), undefined)
  const directory = temporaryDirectory()
  try {
    const rackDir = path.join(directory, 'rack')
    const binDir = path.join(directory, 'bin')
    const home = path.join(directory, 'home')
    mkdirSync(home, { recursive: true })
    const manifest = path.join(directory, 'tools.json')
    writeFileSync(manifest, '{"tools":{"pnpm":{"version":"12.23.0"}}}')
    writeExecutable(path.join(rackDir, 'pnpm'))
    writeExecutable(path.join(binDir, 'pnpm'))
    const environment: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      SHELL: '/bin/zsh',
    }
    const activation = activateManagedPnpm({
      manifest,
      rackDir,
      binDir,
      home,
      environment,
      platform: 'linux',
    })
    assert.equal(activation?.binDir, binDir)
    assert.equal(activation?.version, '12.23.0')
    assert.equal(environment.PATH?.split(path.delimiter)[0], binDir)
    assert.match(
      readFileSync(path.join(home, '.zshrc'), 'utf8'),
      /Vowen managed pnpm PATH/u,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('recoverableError marks failures that setup can fix', () => {
  const error = recoverableError('setup required')
  assert.equal(error.message, 'setup required')
  assert.equal(error.code, 'ERR_MANAGED_PNPM_SETUP_REQUIRED')
})

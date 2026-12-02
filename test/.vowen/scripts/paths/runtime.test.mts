import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  CLAUDE_ACCOUNT_CONFIG,
  CLAUDE_HOME,
  OPENCODE_HOME,
  REPO_ROOT,
  TOOL_CACHE_DIR,
  VOWEN_CACHE_DIR,
  VOWEN_REPORTS_DIR,
  XDG_DATA_HOME,
  clearPath,
  findPackageJson,
  getEnvValue,
  getOsTmpDir,
  getUserHomeDir,
  getVowenAppDir,
  getVowenAppStateDir,
  getVowenDir,
  getVowenDlxDir,
  getVowenHomePath,
  getVowenRackToolDir,
  getVowenRepoClonesDir,
  getVowenStateDbPath,
  repoRootFromDirectory,
  resolveRepoRoot,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

function saveEnv(keys: readonly string[]): Map<string, string | undefined> {
  return new Map(keys.map(key => [key, process.env[key]]))
}

function restoreEnv(snapshot: Map<string, string | undefined>): void {
  for (const [key, value] of snapshot) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

test('getEnvValue reads process.env entries', t => {
  const snapshot = saveEnv(['VOWEN_TEST_ENV_PROBE'])
  t.after(() => restoreEnv(snapshot))

  delete process.env['VOWEN_TEST_ENV_PROBE']
  assert.equal(getEnvValue('VOWEN_TEST_ENV_PROBE'), undefined)

  process.env['VOWEN_TEST_ENV_PROBE'] = 'ok'
  assert.equal(getEnvValue('VOWEN_TEST_ENV_PROBE'), 'ok')
})

test('setPath, clearPath, and getOsTmpDir manage path overrides', t => {
  t.after(() => clearPath('tmpdir'))

  assert.equal(getOsTmpDir(), os.tmpdir())
  setPath('tmpdir', '/override/tmp')
  assert.equal(getOsTmpDir(), '/override/tmp')
  clearPath('tmpdir')
  assert.equal(getOsTmpDir(), os.tmpdir())
})

test('findPackageJson resolves from default, URL, file: URL string, and fs path, and throws when missing', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-runtime-pkg-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  assert.equal(findPackageJson(), path.join(REPO_ROOT, 'package.json'))

  const nested = path.join(tmpDir, 'pkg', 'sub', 'file.mts')
  mkdirSync(path.dirname(nested), { recursive: true })
  const pkgJson = path.join(tmpDir, 'pkg', 'package.json')
  writeFileSync(pkgJson, '{}\n')

  assert.equal(findPackageJson(nested), pkgJson)
  assert.equal(findPackageJson(pathToFileURL(nested)), pkgJson)
  assert.equal(findPackageJson(pathToFileURL(nested).href), pkgJson)

  const noPkgDir = path.join(tmpDir, 'no-pkg')
  mkdirSync(noPkgDir, { recursive: true })
  assert.throws(
    () => findPackageJson(path.join(noPkgDir, 'entry.mts')),
    /No package\.json ancestor found/,
  )
})

test('getUserHomeDir resolves HOME, USERPROFILE, os.homedir(), and tmpdir fallback', t => {
  const snapshot = saveEnv(['HOME', 'USERPROFILE'])
  t.after(() => {
    restoreEnv(snapshot)
    clearPath('tmpdir')
  })

  process.env['HOME'] = '/home/alice'
  process.env['USERPROFILE'] = '/users/alice'
  assert.equal(getUserHomeDir(), '/home/alice')

  delete process.env['HOME']
  assert.equal(getUserHomeDir(), '/users/alice')

  delete process.env['USERPROFILE']
  const osHomeMock = t.mock.method(os, 'homedir', () => '/os/homedir')
  assert.equal(getUserHomeDir(), '/os/homedir')
  osHomeMock.mock.restore()

  const emptyHomeMock = t.mock.method(os, 'homedir', () => '')
  setPath('tmpdir', '/fallback/tmp')
  assert.equal(getUserHomeDir(), '/fallback/tmp')
  emptyHomeMock.mock.restore()

  const throwingHomeMock = t.mock.method(os, 'homedir', () => {
    throw new Error('no homedir')
  })
  assert.equal(getUserHomeDir(), '/fallback/tmp')
  throwingHomeMock.mock.restore()
})

test('Vowen home, app, state, dlx, rack, and clones path helpers', t => {
  const snapshot = saveEnv(['HOME', 'VOWEN_HOME', 'VOWEN_STATE_DIR'])
  t.after(() => {
    restoreEnv(snapshot)
    for (const key of [
      'socket-user-dir',
      'socket-state-dir',
      'socket-tool-cache-dir',
    ]) {
      clearPath(key)
    }
  })

  process.env['HOME'] = '/users/tester'
  delete process.env['VOWEN_HOME']
  delete process.env['VOWEN_STATE_DIR']

  assert.equal(getVowenHomePath(), '/users/tester/.vowen')
  assert.equal(getVowenAppDir('cli'), '/users/tester/.vowen/_cli')
  assert.equal(getVowenDlxDir(), '/users/tester/.vowen/_dlx')
  assert.equal(getVowenDir(), '/users/tester/.vowen/_vowen')
  assert.equal(
    getVowenRepoClonesDir(),
    '/users/tester/.vowen/_vowen/repo-clones',
  )
  assert.equal(
    getVowenRackToolDir({ tool: 'node', version: '26.12.0' }),
    '/users/tester/.vowen/_vowen/rack/node/26.12.0',
  )
  assert.equal(getVowenAppStateDir('auth'), '/users/tester/.vowen/_state/auth')
  assert.equal(
    getVowenStateDbPath('main'),
    '/users/tester/.vowen/_state/main.sqlite',
  )

  process.env['VOWEN_HOME'] = '/custom/vowen-home'
  process.env['VOWEN_STATE_DIR'] = '/custom/vowen-state'
  assert.equal(getVowenHomePath(), '/custom/vowen-home')
  assert.equal(getVowenAppStateDir('auth'), '/custom/vowen-state/auth')

  setPath('socket-user-dir', '/override/home')
  setPath('socket-state-dir', '/override/state')
  setPath('socket-tool-cache-dir', '/override/vowen')
  assert.equal(getVowenHomePath(), '/override/home')
  assert.equal(getVowenDir(), '/override/vowen')
  assert.equal(getVowenAppStateDir('auth'), '/override/state/auth')
})

test('repoRootFromDirectory finds package.json, src/vowen/catalog/manifest.json, or returns undefined', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-root-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const pkgRepo = path.join(tmpDir, 'pkg-repo')
  mkdirSync(path.join(pkgRepo, 'a', 'b'), { recursive: true })
  writeFileSync(path.join(pkgRepo, 'package.json'), '{}\n')
  assert.equal(repoRootFromDirectory(path.join(pkgRepo, 'a', 'b')), pkgRepo)

  const manifestRepo = path.join(tmpDir, 'manifest-repo')
  mkdirSync(path.join(manifestRepo, 'catalog'), { recursive: true })
  mkdirSync(path.join(manifestRepo, 'nested'), { recursive: true })
  writeFileSync(path.join(manifestRepo, 'catalog', 'manifest.json'), '{}\n')
  assert.equal(
    repoRootFromDirectory(path.join(manifestRepo, 'nested')),
    manifestRepo,
  )

  const bareDir = path.join(tmpDir, 'bare')
  mkdirSync(bareDir, { recursive: true })
  assert.equal(repoRootFromDirectory(bareDir), undefined)

  const origCwd = process.cwd()
  t.after(() => process.chdir(origCwd))
  process.chdir(bareDir)
  assert.equal(repoRootFromDirectory('nonexistent-relative-anchor'), undefined)
})

test('resolveRepoRoot supports perry runtime anchor and throws when missing', t => {
  assert.equal(resolveRepoRoot(), REPO_ROOT)

  const originalPerry = Object.getOwnPropertyDescriptor(
    process.versions,
    'perry',
  )
  t.after(() => {
    if (originalPerry) {
      Object.defineProperty(process.versions, 'perry', originalPerry)
    } else {
      delete (process.versions as Record<string, string | undefined>)['perry']
    }
  })

  Object.defineProperty(process.versions, 'perry', {
    configurable: true,
    writable: true,
    value: '1.0.0',
  })

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-no-repo-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const execMock = t.mock.property(
    process,
    'execPath',
    path.join(tmpDir, 'bin', 'app'),
  )
  t.after(() => execMock.mock.restore())

  assert.equal(resolveRepoRoot(), REPO_ROOT)

  const cwdMock = t.mock.method(process, 'cwd', () => tmpDir)
  t.after(() => cwdMock.mock.restore())

  assert.throws(() => resolveRepoRoot(), /Could not resolve repo root/)
})

test('exports runtime directory constants', () => {
  assert.equal(TOOL_CACHE_DIR, path.join(REPO_ROOT, '.cache'))
  assert.equal(VOWEN_CACHE_DIR, path.join(TOOL_CACHE_DIR, 'vowen'))
  assert.equal(VOWEN_REPORTS_DIR, path.join(VOWEN_CACHE_DIR, 'reports'))
  assert.equal(CLAUDE_HOME, path.join(os.homedir(), '.claude'))
  assert.equal(CLAUDE_ACCOUNT_CONFIG, path.join(os.homedir(), '.claude.json'))
  assert.equal(XDG_DATA_HOME, path.join(os.homedir(), '.local', 'share'))
  assert.equal(OPENCODE_HOME, path.join(XDG_DATA_HOME, 'opencode'))
})

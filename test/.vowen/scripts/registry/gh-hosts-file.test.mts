import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

function withEnvSync(
  overrides: Record<string, string | undefined>,
  fn: () => void,
): void {
  const prev = new Map<string, string | undefined>()
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k])
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }
  try {
    fn()
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
  }
}
import {
  formatHostsRestored,
  GH_DEFAULT_HOST,
  ghConfigDir,
  ghHostsAreIntact,
  ghHostsPath,
  hostsTextHasHost,
  readGhHosts,
  restoreGhHostsWhenWiped,
  writeGhHostsAtomic,
} from '../../../../.vowen/scripts/registry/gh-hosts-file.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-hosts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('ghConfigDir honors GH_CONFIG_DIR, XDG_CONFIG_HOME, and homedir fallback', () => {
  assert.equal(
    ghConfigDir({
      GH_CONFIG_DIR: '/custom/gh',
      XDG_CONFIG_HOME: '/ignored/xdg',
    }),
    '/custom/gh',
  )
  assert.equal(
    ghConfigDir({ XDG_CONFIG_HOME: '/custom/xdg' }),
    path.join('/custom/xdg', 'gh'),
  )
  assert.equal(ghConfigDir({}), path.join(os.homedir(), '.config', 'gh'))

  withEnvSync({ GH_CONFIG_DIR: '/env/gh', XDG_CONFIG_HOME: undefined }, () => {
    assert.equal(ghConfigDir(), '/env/gh')
    assert.equal(ghHostsPath(), path.join('/env/gh', 'hosts.yml'))
  })
})

test('ghHostsPath appends hosts.yml to ghConfigDir', () => {
  assert.equal(
    ghHostsPath({ GH_CONFIG_DIR: '/tmp/gh-config' }),
    path.join('/tmp/gh-config', 'hosts.yml'),
  )
})

test('hostsTextHasHost detects intact, wiped, quoted, indented, and custom hosts', () => {
  assert.equal(GH_DEFAULT_HOST, 'github.com')
  assert.equal(hostsTextHasHost(undefined), false)
  assert.equal(hostsTextHasHost(''), false)
  assert.equal(hostsTextHasHost('   \n\t  '), false)
  assert.equal(hostsTextHasHost('{}'), false)
  assert.equal(hostsTextHasHost('null'), false)
  assert.equal(hostsTextHasHost('~'), false)

  assert.equal(
    hostsTextHasHost(
      [
        '# comment',
        '  github.com: indented-not-a-key',
        '\tgithub.com: tab-indented',
        'not-a-mapping-line',
        'enterprise.example.com:',
        '  user: octocat',
      ].join('\n'),
    ),
    false,
  )

  assert.equal(hostsTextHasHost('github.com:\r\n  user: octocat\r\n'), true)
  assert.equal(hostsTextHasHost("'github.com':\n  user: octocat\n"), true)
  assert.equal(hostsTextHasHost('"github.com":\n  user: octocat\n'), true)
  assert.equal(
    hostsTextHasHost('ghe.internal:\n  user: octocat\n', {
      host: 'ghe.internal',
    }),
    true,
  )
})

test('readGhHosts reads existing file, returns undefined when missing, and defaults to ghHostsPath', t => {
  const dir = createTempDir(t)
  const filePath = path.join(dir, 'hosts.yml')

  assert.equal(readGhHosts({ filePath }), undefined)

  writeFileSync(filePath, 'github.com:\n  user: octocat\n', 'utf8')
  assert.equal(readGhHosts({ filePath }), 'github.com:\n  user: octocat\n')

  withEnvSync({ GH_CONFIG_DIR: dir }, () => {
    assert.equal(readGhHosts(), 'github.com:\n  user: octocat\n')
  })
})

test('writeGhHostsAtomic writes file atomically with 0600 permissions and cleans temp on rename failure', t => {
  const dir = createTempDir(t)
  const nestedPath = path.join(dir, 'nested', 'hosts.yml')

  writeGhHostsAtomic(nestedPath, 'github.com:\n  user: octocat\n')
  assert.equal(
    readGhHosts({ filePath: nestedPath }),
    'github.com:\n  user: octocat\n',
  )
  assert.equal(statSync(nestedPath).mode & 0o777, 0o600)

  const dirTarget = path.join(dir, 'existing-dir')
  mkdirSync(path.join(dirTarget, 'child'), { recursive: true })
  assert.throws(() => {
    writeGhHostsAtomic(dirTarget, 'github.com:\n  user: octocat\n')
  })
  const tempLeftover = path.join(dir, `.hosts.yml.${process.pid}.tmp`)
  assert.equal(readGhHosts({ filePath: tempLeftover }), undefined)
})

test('restoreGhHostsWhenWiped restores only when before was valid and current file lost host', t => {
  const dir = createTempDir(t)
  const filePath = path.join(dir, 'hosts.yml')
  const validSnapshot = 'github.com:\n  user: octocat\n  git_protocol: ssh\n'

  assert.equal(restoreGhHostsWhenWiped({ before: undefined, filePath }), false)
  assert.equal(restoreGhHostsWhenWiped({ before: '{}', filePath }), false)

  writeFileSync(filePath, validSnapshot, 'utf8')
  assert.equal(
    restoreGhHostsWhenWiped({ before: validSnapshot, filePath }),
    false,
  )

  writeFileSync(filePath, '{}\n', 'utf8')
  assert.equal(
    restoreGhHostsWhenWiped({ before: validSnapshot, filePath }),
    true,
  )
  assert.equal(readGhHosts({ filePath }), validSnapshot)

  const customSnapshot = 'ghe.example.com:\n  user: octocat\n'
  withEnvSync({ GH_CONFIG_DIR: dir }, () => {
    writeFileSync(filePath, '{}\n', 'utf8')
    assert.equal(
      restoreGhHostsWhenWiped({
        before: customSnapshot,
        host: 'ghe.example.com',
      }),
      true,
    )
    assert.equal(readGhHosts(), customSnapshot)
  })
})

test('ghHostsAreIntact checks existence and host registration', t => {
  const dir = createTempDir(t)
  const filePath = path.join(dir, 'hosts.yml')

  assert.equal(ghHostsAreIntact({ filePath }), false)

  writeFileSync(filePath, '{}\n', 'utf8')
  assert.equal(ghHostsAreIntact({ filePath }), false)

  writeFileSync(filePath, 'github.com:\n  user: octocat\n', 'utf8')
  assert.equal(ghHostsAreIntact({ filePath }), true)

  withEnvSync({ GH_CONFIG_DIR: dir }, () => {
    assert.equal(ghHostsAreIntact(), true)
    assert.equal(ghHostsAreIntact({ host: 'other.example.com' }), false)
  })
})

test('formatHostsRestored names the restored file path and keyring cause', () => {
  const message = formatHostsRestored('/tmp/gh/hosts.yml')
  assert.match(message, /\/tmp\/gh\/hosts\.yml/u)
  assert.match(message, /keyring token was never touched/u)
})

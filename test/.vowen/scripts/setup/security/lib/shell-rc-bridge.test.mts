import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  buildBlockBody,
  escapeRegExp,
  installShellRcBridge,
  pickRcFile,
  shellSingleQuote,
  uninstallShellRcBridge,
} from '../../../../../../.vowen/scripts/setup/security/lib/shell-rc-bridge.mts'

function setupMockEnv(
  t: test.TestContext,
  options: { platform?: NodeJS.Platform; shell?: string | undefined } = {},
): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-shell-rc-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  t.mock.method(os, 'homedir', () => home)
  t.mock.method(os, 'platform', () => options.platform ?? 'darwin')

  const hadShell = Object.prototype.hasOwnProperty.call(process.env, 'SHELL')
  const prevShell = process.env['SHELL']
  t.after(() => {
    if (hadShell) {
      process.env['SHELL'] = prevShell
    } else {
      delete process.env['SHELL']
    }
  })

  if (options.shell === undefined) {
    delete process.env['SHELL']
  } else {
    process.env['SHELL'] = options.shell
  }

  return home
}

test('shellSingleQuote escapes embedded single quotes safely', () => {
  assert.equal(shellSingleQuote('abc123'), "'abc123'")
  assert.equal(shellSingleQuote("it's$ok`cmd`"), "'it'\\''s$ok`cmd`'")
})

test('escapeRegExp escapes regex metacharacters', () => {
  assert.equal(
    escapeRegExp('a.b*c+d?^e${f}(g)|[h]\\i'),
    'a\\.b\\*c\\+d\\?\\^e\\$\\{f\\}\\(g\\)\\|\\[h\\]\\\\i',
  )
})

test('buildBlockBody includes token, vowen env, copilot wrapper, and brew knobs', () => {
  const body = buildBlockBody("tok'val")
  assert.match(body, /export SOCKET_API_KEY='tok'\\''val'/u)
  assert.match(body, /copilot\(\)/u)
  assert.match(body, /export HOMEBREW_NO_AUTO_UPDATE='1'/u)
  assert.match(body, /export HOMEBREW_REQUIRE_TAP_TRUST='1'/u)
  assert.match(body, /export HOMEBREW_CASK_OPTS/u)
})

test('pickRcFile selects zsh, bash variants, or undefined', t => {
  const home = setupMockEnv(t, { shell: '/bin/zsh' })
  assert.equal(pickRcFile(), path.join(home, '.zshenv'))

  process.env['SHELL'] = '/bin/bash'
  // Neither .bashrc nor .bash_profile exists -> defaults to .bashrc
  assert.equal(pickRcFile(), path.join(home, '.bashrc'))

  // Only .bash_profile exists -> selects .bash_profile
  const bashProfile = path.join(home, '.bash_profile')
  writeFileSync(bashProfile, '# profile\n')
  assert.equal(pickRcFile(), bashProfile)

  // .bashrc exists -> prefers .bashrc
  const bashrc = path.join(home, '.bashrc')
  writeFileSync(bashrc, '# bashrc\n')
  assert.equal(pickRcFile(), bashrc)

  // Unsupported shell or missing SHELL -> undefined
  process.env['SHELL'] = '/usr/local/bin/fish'
  assert.equal(pickRcFile(), undefined)

  delete process.env['SHELL']
  assert.equal(pickRcFile(), undefined)
})

test('installShellRcBridge validates token, platform, and shell', t => {
  setupMockEnv(t, { platform: 'darwin', shell: '/bin/zsh' })

  assert.throws(
    () => installShellRcBridge(''),
    TypeError,
    'empty token throws TypeError',
  )
  assert.throws(
    () => installShellRcBridge(123 as unknown as string),
    TypeError,
    'non-string token throws TypeError',
  )

  t.mock.method(os, 'platform', () => 'linux')
  assert.equal(installShellRcBridge('tok-1'), undefined)

  t.mock.method(os, 'platform', () => 'darwin')
  process.env['SHELL'] = '/bin/fish'
  assert.equal(installShellRcBridge('tok-1'), undefined)
})

test('installShellRcBridge handles insert, unchanged, update, and newline cases', t => {
  const home = setupMockEnv(t, { platform: 'darwin', shell: '/bin/zsh' })
  const rcPath = path.join(home, '.zshenv')

  // 1. Fresh non-existent rc file -> inserted
  const first = installShellRcBridge('token-one')
  assert.deepEqual(first, { outcome: 'inserted', rcPath })

  // 2. Same token -> unchanged
  const second = installShellRcBridge('token-one')
  assert.deepEqual(second, { outcome: 'unchanged', rcPath })

  // 3. Different token -> updated
  const third = installShellRcBridge('token-two')
  assert.deepEqual(third, { outcome: 'updated', rcPath })
  const updatedContent = readFileSync(rcPath, 'utf8')
  assert.match(updatedContent, /export SOCKET_API_KEY='token-two'/u)
  assert.doesNotMatch(updatedContent, /token-one/u)

  // 4. Existing content without trailing newline -> adds \n\n prefix
  writeFileSync(rcPath, 'export PATH="/usr/local/bin:$PATH"')
  assert.deepEqual(installShellRcBridge('token-three'), {
    outcome: 'inserted',
    rcPath,
  })
  assert.match(
    readFileSync(rcPath, 'utf8'),
    /^export PATH="\/usr\/local\/bin:\$PATH"\n\n# BEGIN vowen-security env/u,
  )

  // 5. Existing content with single trailing newline -> adds \n prefix
  writeFileSync(rcPath, 'export FOO=1\n')
  assert.deepEqual(installShellRcBridge('token-four'), {
    outcome: 'inserted',
    rcPath,
  })
  assert.match(
    readFileSync(rcPath, 'utf8'),
    /^export FOO=1\n\n# BEGIN vowen-security env/u,
  )

  // 6. Existing content with double trailing newline -> no extra newline prefix
  writeFileSync(rcPath, 'export BAR=2\n\n')
  assert.deepEqual(installShellRcBridge('token-five'), {
    outcome: 'inserted',
    rcPath,
  })
  assert.match(
    readFileSync(rcPath, 'utf8'),
    /^export BAR=2\n\n# BEGIN vowen-security env/u,
  )

  // 7. Existing legacy block alongside canonical block -> strips legacy and updates
  writeFileSync(
    rcPath,
    [
      'export BAR=2',
      '',
      '# BEGIN vowen-cli env (managed)',
      'export SOCKET_API_KEY="$(security find-generic-password)"',
      '# END vowen-cli env',
      '',
      '# BEGIN vowen-security env (managed)',
      "export SOCKET_API_KEY='old-tok'",
      '# END vowen-security env',
      '',
    ].join('\n'),
  )
  assert.deepEqual(installShellRcBridge('token-six'), {
    outcome: 'updated',
    rcPath,
  })
  const afterLegacy = readFileSync(rcPath, 'utf8')
  assert.doesNotMatch(afterLegacy, /vowen-cli/u)
  assert.match(afterLegacy, /export BAR=2/u)
  assert.match(afterLegacy, /export SOCKET_API_KEY='token-six'/u)
})

test('uninstallShellRcBridge handles non-darwin, missing rc, absent block, and removal', t => {
  const home = setupMockEnv(t, { platform: 'linux', shell: '/bin/zsh' })
  assert.equal(uninstallShellRcBridge(), false)

  t.mock.method(os, 'platform', () => 'darwin')
  process.env['SHELL'] = '/bin/fish'
  assert.equal(uninstallShellRcBridge(), false)

  process.env['SHELL'] = '/bin/zsh'
  const rcPath = path.join(home, '.zshenv')
  // File does not exist yet
  assert.equal(uninstallShellRcBridge(), false)

  // File exists without managed block
  writeFileSync(rcPath, 'export FOO=bar\n')
  assert.equal(uninstallShellRcBridge(), false)

  // Install then uninstall, preserving surrounding content
  installShellRcBridge('token-remove-me')
  writeFileSync(rcPath, `${readFileSync(rcPath, 'utf8')}export AFTER=baz\n`)
  assert.equal(uninstallShellRcBridge(), true)
  const remaining = readFileSync(rcPath, 'utf8')
  assert.doesNotMatch(remaining, /BEGIN vowen-security env/u)
  assert.match(remaining, /export FOO=bar/u)
  assert.match(remaining, /export AFTER=baz/u)
})

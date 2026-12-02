import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  RESTART_THROTTLE_SECONDS,
  SERVICE_LABEL,
  SERVICE_NAME,
  WATCHDOG_DESCRIPTION,
  WATCHDOG_LABEL,
  WATCHDOG_NAME,
  assertNoSecretEnv,
  errLogPath,
  isSupportedPlatform,
  loginShell,
  loginShellCommand,
  outLogPath,
  renderLaunchdPlist,
  renderScheduledTaskXml,
  renderServiceUnit,
  renderSystemdUnit,
  renderWatchdogUnit,
  shellQuote,
  type ServiceUnitConfig,
} from '../../../../../../.vowen/scripts/ai/balancer/service/units.mts'

const BASE_CONFIG: ServiceUnitConfig = {
  logDir: '/var/log/vowen',
  nodePath: '/usr/local/bin/node',
  port: 7778,
  script: '/opt/vowen/proxy.mts',
  workingDirectory: '/opt/vowen',
}

describe('service-units', () => {
  it('exports expected identity and throttle constants', () => {
    assert.equal(SERVICE_LABEL, 'dev.vowen.ai-balancer')
    assert.equal(SERVICE_NAME, 'socket-ai-balancer')
    assert.equal(RESTART_THROTTLE_SECONDS, 10)
    assert.equal(WATCHDOG_LABEL, 'dev.vowen.ai-balancer-watchdog')
    assert.equal(WATCHDOG_NAME, 'socket-ai-balancer-watchdog')
    assert.equal(WATCHDOG_DESCRIPTION, 'Vowen AI balancer watchdog')
  })

  it('assertNoSecretEnv allows undefined or non-secret keys and rejects credential-shaped keys', () => {
    assert.doesNotThrow(() => assertNoSecretEnv(undefined))
    assert.doesNotThrow(() =>
      assertNoSecretEnv({
        HOME: '/Users/tester',
        NODE_ENV: 'production',
        VOWEN_PORT: '7778',
      }),
    )

    for (const secretName of [
      'API_KEY',
      'auth_token',
      'CLIENT_SECRET',
      'DB_PASSWORD',
      'USER_PASSWD',
      'aws_cred',
    ]) {
      assert.throws(
        () => assertNoSecretEnv({ OK: '1', [secretName]: 'sensitive' }),
        new RegExp(`Refusing to write ${secretName} into a service unit`),
      )
    }
  })

  it('shellQuote and loginShell helpers quote values and resolve login shells', () => {
    assert.equal(shellQuote('plain'), "'plain'")
    assert.equal(shellQuote("a'b c"), `'a'\\''b c'`)
    assert.equal(shellQuote(''), "''")

    assert.equal(loginShell(undefined), '/bin/sh')
    assert.equal(loginShell(''), '/bin/sh')
    assert.equal(loginShell('zsh'), '/bin/sh')
    assert.equal(loginShell('/bin/zsh'), '/bin/zsh')
    assert.equal(loginShell('/opt/homebrew/bin/fish'), '/opt/homebrew/bin/fish')

    assert.equal(
      loginShellCommand(BASE_CONFIG),
      `exec '/usr/local/bin/node' '/opt/vowen/proxy.mts' '--port' '7778'`,
    )
    assert.equal(
      loginShellCommand({
        ...BASE_CONFIG,
        args: ['--flag', "it's"],
        nodePath: "/opt/node's/bin/node",
        script: '/opt/my app/proxy.mts',
      }),
      `exec '/opt/node'\\''s/bin/node' '/opt/my app/proxy.mts' '--flag' 'it'\\''s'`,
    )
    assert.equal(
      loginShellCommand({ ...BASE_CONFIG, args: [] }),
      `exec '/usr/local/bin/node' '/opt/vowen/proxy.mts' `,
    )

    assert.equal(
      outLogPath('/var/log/vowen'),
      path.join('/var/log/vowen', 'proxy.out.log'),
    )
    assert.equal(
      errLogPath('/var/log/vowen'),
      path.join('/var/log/vowen', 'proxy.err.log'),
    )
  })

  it('renderLaunchdPlist renders default, customized, env, and XML-escaped units', () => {
    const basic = renderLaunchdPlist(BASE_CONFIG)
    assert.match(
      basic,
      /<key>Label<\/key>\s*<string>dev\.vowen\.ai-balancer<\/string>/,
    )
    assert.match(basic, /<string>\/bin\/sh<\/string>/)
    assert.match(basic, /<key>KeepAlive<\/key>\s*<true\/>/)
    assert.match(basic, /<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/)
    assert.doesNotMatch(basic, /<key>EnvironmentVariables<\/key>/)

    const custom = renderLaunchdPlist({
      ...BASE_CONFIG,
      env: { 'A&B': '<"val">' },
      label: 'dev.vowen.custom',
      logDir: '/tmp/a&b',
      restartOnFailure: true,
      shell: '/bin/zsh',
      workingDirectory: '/opt/<work>',
    })
    assert.match(custom, /<string>dev\.vowen\.custom<\/string>/)
    assert.match(custom, /<string>\/bin\/zsh<\/string>/)
    assert.match(
      custom,
      /<key>KeepAlive<\/key>\s*<dict><key>SuccessfulExit<\/key><false\/><\/dict>/,
    )
    assert.match(custom, /<key>EnvironmentVariables<\/key>/)
    assert.match(
      custom,
      /<key>A&amp;B<\/key>\s*<string>&lt;&quot;val&quot;&gt;<\/string>/,
    )
    assert.match(custom, /<string>\/opt\/&lt;work&gt;<\/string>/)
    assert.match(custom, /proxy\.out\.log/)
    assert.match(custom, /a&amp;b/)

    assert.throws(() =>
      renderLaunchdPlist({ ...BASE_CONFIG, env: { SECRET_VALUE: 'x' } }),
    )
  })

  it('renderSystemdUnit renders default, customized, and env units', () => {
    const basic = renderSystemdUnit(BASE_CONFIG)
    assert.match(basic, /Description=Vowen AI balancer proxy/)
    assert.match(basic, /ExecStart=\/bin\/sh -lc /)
    assert.match(basic, /WorkingDirectory=\/opt\/vowen/)
    assert.match(basic, /Restart=always/)
    assert.match(basic, /RestartSec=10/)
    assert.match(basic, /StandardOutput=append:.*proxy\.out\.log/)
    assert.match(basic, /StandardError=append:.*proxy\.err\.log/)
    assert.doesNotMatch(basic, /Environment=/)

    const custom = renderSystemdUnit({
      ...BASE_CONFIG,
      description: 'Custom proxy',
      env: { FOO: 'bar', MODE: 'fast' },
      restartOnFailure: true,
      shell: '/usr/bin/fish',
    })
    assert.match(custom, /Description=Custom proxy/)
    assert.match(custom, /ExecStart=\/usr\/bin\/fish -lc /)
    assert.match(custom, /Environment=FOO=bar\nEnvironment=MODE=fast\n/)
    assert.match(custom, /Restart=on-failure/)

    assert.throws(() =>
      renderSystemdUnit({ ...BASE_CONFIG, env: { API_TOKEN: 'x' } }),
    )
  })

  it('renderScheduledTaskXml renders default, customized, env, and XML-escaped tasks', () => {
    const basic = renderScheduledTaskXml(BASE_CONFIG)
    assert.match(basic, /<URI>\\socket-ai-balancer<\/URI>/)
    assert.match(basic, /<Description>Vowen AI balancer proxy<\/Description>/)
    assert.match(basic, /<Interval>PT10S<\/Interval>/)
    assert.match(
      basic,
      /<Arguments>\/c &quot;\/usr\/local\/bin\/node&quot; &quot;\/opt\/vowen\/proxy\.mts&quot; --port 7778 &gt;&gt;/,
    )

    const custom = renderScheduledTaskXml({
      ...BASE_CONFIG,
      args: ['--health', '--verbose'],
      description: 'Proxy <dev> & "qa"',
      env: { VOWEN_MODE: 'test' },
      name: 'custom-task',
    })
    assert.match(custom, /<URI>\\custom-task<\/URI>/)
    assert.match(
      custom,
      /<Description>Proxy &lt;dev&gt; &amp; &quot;qa&quot;<\/Description>/,
    )
    assert.match(custom, /set &quot;VOWEN_MODE=test&quot; &amp;&amp; /)
    assert.match(custom, /--health --verbose &gt;&gt;/)

    assert.throws(() =>
      renderScheduledTaskXml({ ...BASE_CONFIG, env: { PASSWD: 'x' } }),
    )
  })

  it('isSupportedPlatform, renderServiceUnit, and renderWatchdogUnit handle all platforms', () => {
    assert.equal(isSupportedPlatform('darwin'), true)
    assert.equal(isSupportedPlatform('linux'), true)
    assert.equal(isSupportedPlatform('win32'), true)
    assert.equal(isSupportedPlatform('freebsd'), false)
    assert.equal(isSupportedPlatform(''), false)

    assert.equal(
      renderServiceUnit('darwin', BASE_CONFIG),
      renderLaunchdPlist(BASE_CONFIG),
    )
    assert.equal(
      renderServiceUnit('linux', BASE_CONFIG),
      renderSystemdUnit(BASE_CONFIG),
    )
    assert.equal(
      renderServiceUnit('win32', BASE_CONFIG),
      renderScheduledTaskXml(BASE_CONFIG),
    )

    const watchdogScript = '/opt/vowen/watchdog.mts'
    const darwinWatchdog = renderWatchdogUnit(
      'darwin',
      BASE_CONFIG,
      watchdogScript,
    )
    assert.match(
      darwinWatchdog,
      /<string>dev\.vowen\.ai-balancer-watchdog<\/string>/,
    )
    assert.match(darwinWatchdog, /watchdog\.mts/)
    assert.doesNotMatch(darwinWatchdog, /--port/)

    const linuxWatchdog = renderWatchdogUnit(
      'linux',
      BASE_CONFIG,
      watchdogScript,
    )
    assert.match(linuxWatchdog, /Description=Vowen AI balancer watchdog/)
    assert.match(linuxWatchdog, /watchdog\.mts/)
    assert.doesNotMatch(linuxWatchdog, /--port/)

    const winWatchdog = renderWatchdogUnit('win32', BASE_CONFIG, watchdogScript)
    assert.match(winWatchdog, /<URI>\\socket-ai-balancer-watchdog<\/URI>/)
    assert.match(
      winWatchdog,
      /<Description>Vowen AI balancer watchdog<\/Description>/,
    )
    assert.match(winWatchdog, /watchdog\.mts/)
    assert.doesNotMatch(winWatchdog, /--port/)
  })
})

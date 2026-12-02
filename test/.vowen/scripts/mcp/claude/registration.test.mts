import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  claudeMcpRegistrationMatches,
  planClaudeMcpLocalRegistration,
  registerClaudeMcpProjectServer,
} from '../../../../../.vowen/scripts/mcp/claude/registration.mts'
import type {
  McpCommandConfig,
  McpCommandResult,
  McpInvocation,
} from '../../../../../.vowen/scripts/mcp/connection/process.mts'
import type {
  McpConnectionDependencies,
  McpConnectionRequest,
} from '../../../../../.vowen/scripts/mcp/connection/service.mts'

const SLACK_CLIENT_ID = '1601185624273.8899143856786'

function makeNativeOutput(options: {
  header?: string | undefined
  scope?: string | undefined
  type?: string | undefined
  url?: string | undefined
  oauth?: string | undefined
  status?: string | undefined
  extraLines?: readonly string[] | undefined
}): string {
  const lines = [options.header ?? 'feet-slack:']
  if (options.scope !== undefined) {
    lines.push(`  Scope: ${options.scope}`)
  }
  if (options.type !== undefined) {
    lines.push(`  Type: ${options.type}`)
  }
  if (options.url !== undefined) {
    lines.push(`  URL: ${options.url}`)
  }
  if (options.oauth !== undefined) {
    lines.push(`  OAuth: ${options.oauth}`)
  }
  if (options.status !== undefined) {
    lines.push(`  Status: ${options.status}`)
  }
  if (options.extraLines) {
    lines.push(...options.extraLines)
  }
  return lines.join('\n')
}

function makeRequest(
  cwd: string,
  overrides: Partial<McpConnectionRequest> = {},
): McpConnectionRequest {
  return {
    provider: 'slack',
    client: 'claude',
    connect: true,
    timeoutMs: 30_000,
    cwd,
    registration: {
      kind: 'http',
      url: 'https://mcp.slack.com/mcp',
      oauth: { clientId: SLACK_CLIENT_ID, callbackPort: 3118 },
    },
    ...overrides,
  }
}

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-claude-reg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('claudeMcpRegistrationMatches validates provider OAuth metadata, scope, and duplicate fields', () => {
  assert.equal(
    claudeMcpRegistrationMatches('readme', 'vowen-readme:\n', 'project'),
    false,
  )

  const slackProject = makeNativeOutput({
    header: 'feet-slack:',
    scope: 'Project config (shared via .mcp.json)',
    type: 'http',
    url: 'https://mcp.slack.com/mcp',
    oauth: `client_id configured, callback_port 3118`,
    status: '! Pending approval',
  })
  assert.equal(
    claudeMcpRegistrationMatches('slack', slackProject, 'project'),
    true,
  )
  assert.equal(
    claudeMcpRegistrationMatches('slack', slackProject, 'local'),
    false,
  )

  const slackLocalCustom = makeNativeOutput({
    header: '\n  vowen-slack:',
    scope: 'Local config (private to you in this project)',
    type: 'http',
    url: 'https://mcp.slack.com/mcp',
    oauth: 'client_id configured, callback_port 3118',
    status: '✓ Connected',
  })
  assert.equal(
    claudeMcpRegistrationMatches('slack', slackLocalCustom, 'local', {
      serverName: 'vowen-slack',
    }),
    true,
  )

  const linearProject = makeNativeOutput({
    header: 'vowen-linear:',
    scope: 'Project config (shared via .mcp.json)',
    type: 'http',
    url: 'https://mcp.linear.app/mcp',
    status: '! Pending approval',
  })
  assert.equal(
    claudeMcpRegistrationMatches('linear', linearProject, 'project'),
    true,
  )
  assert.equal(
    claudeMcpRegistrationMatches(
      'linear',
      `${linearProject}\n  OAuth: client_id configured`,
      'project',
    ),
    false,
  )

  assert.equal(
    claudeMcpRegistrationMatches(
      'slack',
      `${slackProject}\n  URL: https://mcp.slack.com/mcp`,
      'project',
    ),
    false,
  )
  assert.equal(
    claudeMcpRegistrationMatches(
      'slack',
      makeNativeOutput({
        header: 'feet-slack:',
        scope: 'Project config (shared via .mcp.json)',
        type: 'stdio',
        url: 'https://mcp.slack.com/mcp',
        oauth: 'client_id configured, callback_port 3118',
      }),
      'project',
    ),
    false,
  )
})

test('planClaudeMcpLocalRegistration plans local registration args and rejects non-matching states', () => {
  const canonicalSlack = JSON.stringify({
    mcpServers: {
      'feet-slack': {
        type: 'http',
        url: 'https://mcp.slack.com/mcp',
        oauth: { clientId: SLACK_CLIENT_ID, callbackPort: 3118 },
      },
    },
  })
  const slackApproval = makeNativeOutput({
    header: 'feet-slack:',
    scope: 'Project config (shared via .mcp.json)',
    type: 'http',
    url: 'https://mcp.slack.com/mcp',
    oauth: 'client_id configured, callback_port 3118',
    status: 'Pending approval',
  })
  assert.deepEqual(
    planClaudeMcpLocalRegistration('slack', canonicalSlack, slackApproval),
    [
      'mcp',
      'add',
      '--scope',
      'local',
      '--transport',
      'http',
      '--client-id',
      SLACK_CLIENT_ID,
      '--callback-port',
      '3118',
      'feet-slack',
      'https://mcp.slack.com/mcp',
    ],
  )

  const canonicalLinear = JSON.stringify({
    mcpServers: {
      'vowen-linear': {
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
      },
    },
  })
  const linearApproval = makeNativeOutput({
    header: 'vowen-linear:',
    scope: 'Project config (shared via .mcp.json)',
    type: 'http',
    url: 'https://mcp.linear.app/mcp',
    status: 'Pending approval',
  })
  assert.deepEqual(
    planClaudeMcpLocalRegistration('linear', canonicalLinear, linearApproval),
    [
      'mcp',
      'add',
      '--scope',
      'local',
      '--transport',
      'http',
      'vowen-linear',
      'https://mcp.linear.app/mcp',
    ],
  )

  // Non-matching scope
  assert.equal(
    planClaudeMcpLocalRegistration(
      'linear',
      canonicalLinear,
      makeNativeOutput({
        header: 'vowen-linear:',
        scope: 'Local config (private to you in this project)',
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
        status: 'Pending approval',
      }),
    ),
    undefined,
  )

  // Not approval-required
  assert.equal(
    planClaudeMcpLocalRegistration(
      'linear',
      canonicalLinear,
      makeNativeOutput({
        header: 'vowen-linear:',
        scope: 'Project config (shared via .mcp.json)',
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
        status: 'Connected',
      }),
    ),
    undefined,
  )

  // Missing server in canonical config
  assert.equal(
    planClaudeMcpLocalRegistration(
      'linear',
      JSON.stringify({ mcpServers: {} }),
      linearApproval,
    ),
    undefined,
  )

  // Stdio server or mismatched URL for custom serverName
  const customLinearApproval = makeNativeOutput({
    header: 'custom-linear:',
    scope: 'Project config (shared via .mcp.json)',
    type: 'http',
    url: 'https://mcp.linear.app/mcp',
    status: 'Pending approval',
  })
  assert.equal(
    planClaudeMcpLocalRegistration(
      'linear',
      JSON.stringify({
        mcpServers: {
          'custom-linear': { command: 'node', args: ['server.mjs'] },
        },
      }),
      customLinearApproval,
      { serverName: 'custom-linear' },
    ),
    undefined,
  )
  assert.equal(
    planClaudeMcpLocalRegistration(
      'linear',
      JSON.stringify({
        mcpServers: {
          'custom-linear': {
            type: 'http',
            url: 'https://example.com/other-mcp',
          },
        },
      }),
      customLinearApproval,
      { serverName: 'custom-linear' },
    ),
    undefined,
  )
})

test('registerClaudeMcpProjectServer handles preconditions, invalid configs, and command outcomes', async t => {
  const dir = createTempDir(t)
  const baseDeps: McpConnectionDependencies = {
    command: 'claude',
    env: {},
    openUrl: () => {},
    run: async () => ({ outcome: 'completed', code: 0, stdout: '' }),
  }

  // Early returns before reading .mcp.json
  assert.equal(
    await registerClaudeMcpProjectServer(
      makeRequest(dir, { connect: false }),
      baseDeps,
    ),
    undefined,
  )
  assert.equal(
    await registerClaudeMcpProjectServer(
      makeRequest(dir, { client: 'codex' }),
      baseDeps,
    ),
    undefined,
  )
  assert.equal(
    await registerClaudeMcpProjectServer(makeRequest(dir), {
      ...baseDeps,
      command: undefined,
    }),
    undefined,
  )
  assert.equal(
    await registerClaudeMcpProjectServer(
      makeRequest(dir, { provider: 'readme' }),
      baseDeps,
    ),
    undefined,
  )

  // Missing .mcp.json and invalid .mcp.json
  assert.equal(
    await registerClaudeMcpProjectServer(makeRequest(dir), baseDeps),
    undefined,
  )
  writeFileSync(path.join(dir, '.mcp.json'), '{not-json', 'utf8')
  assert.equal(
    await registerClaudeMcpProjectServer(makeRequest(dir), baseDeps),
    undefined,
  )

  // Valid .mcp.json
  writeFileSync(
    path.join(dir, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'feet-slack': {
          type: 'http',
          url: 'https://mcp.slack.com/mcp',
          oauth: { clientId: SLACK_CLIENT_ID, callbackPort: 3118 },
        },
      },
    }),
    'utf8',
  )

  // before stopped / non-zero / unplanned
  assert.equal(
    await registerClaudeMcpProjectServer(makeRequest(dir), {
      ...baseDeps,
      run: async () => ({ outcome: 'timed-out', stdout: '' }),
    }),
    'timed-out',
  )
  assert.equal(
    await registerClaudeMcpProjectServer(makeRequest(dir), {
      ...baseDeps,
      run: async () => ({ outcome: 'completed', code: 1, stdout: '' }),
    }),
    'failed',
  )
  assert.equal(
    await registerClaudeMcpProjectServer(makeRequest(dir), {
      ...baseDeps,
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: makeNativeOutput({
          header: 'feet-slack:',
          scope: 'Project config (shared via .mcp.json)',
          type: 'http',
          url: 'https://mcp.slack.com/mcp',
          oauth: 'client_id configured, callback_port 3118',
          status: 'Connected',
        }),
      }),
    }),
    undefined,
  )
})

test('registerClaudeMcpProjectServer executes add and verifies local registration state', async t => {
  const dir = createTempDir(t)
  writeFileSync(
    path.join(dir, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'feet-slack': {
          type: 'http',
          url: 'https://mcp.slack.com/mcp',
          oauth: { clientId: SLACK_CLIENT_ID, callbackPort: 3118 },
        },
      },
    }),
    'utf8',
  )

  const beforeStdout = makeNativeOutput({
    header: 'feet-slack:',
    scope: 'Project config (shared via .mcp.json)',
    type: 'http',
    url: 'https://mcp.slack.com/mcp',
    oauth: 'client_id configured, callback_port 3118',
    status: '! Pending approval',
  })
  const afterLocalStdout = (status: string) =>
    makeNativeOutput({
      header: 'feet-slack:',
      scope: 'Local config (private to you in this project)',
      type: 'http',
      url: 'https://mcp.slack.com/mcp',
      oauth: 'client_id configured, callback_port 3118',
      status,
    })

  async function runSequence(
    responses: McpCommandResult[],
    requestOverrides: Partial<McpConnectionRequest> = {},
    signal?: AbortSignal | undefined,
  ) {
    const calls: Array<{
      invocation: McpInvocation
      config: McpCommandConfig
    }> = []
    const state = await registerClaudeMcpProjectServer(
      makeRequest(dir, requestOverrides),
      {
        command: 'claude',
        env: {},
        openUrl: () => {},
        signal,
        run: async (invocation, config) => {
          calls.push({ invocation, config })
          return responses.shift()!
        },
      },
    )
    return { state, calls }
  }

  // add stopped
  assert.equal(
    (
      await runSequence([
        { outcome: 'completed', code: 0, stdout: beforeStdout },
        { outcome: 'cancelled', stdout: '' },
      ])
    ).state,
    'cancelled',
  )

  // add non-zero
  assert.equal(
    (
      await runSequence([
        { outcome: 'completed', code: 0, stdout: beforeStdout },
        { outcome: 'completed', code: 2, stdout: '' },
      ])
    ).state,
    'failed',
  )

  // after stopped
  assert.equal(
    (
      await runSequence([
        { outcome: 'completed', code: 0, stdout: beforeStdout },
        { outcome: 'completed', code: 0, stdout: '' },
        { outcome: 'unavailable', stdout: '' },
      ])
    ).state,
    'client-unavailable',
  )

  // after non-zero and after mismatched scope
  assert.equal(
    (
      await runSequence([
        { outcome: 'completed', code: 0, stdout: beforeStdout },
        { outcome: 'completed', code: 0, stdout: '' },
        {
          outcome: 'completed',
          code: 1,
          stdout: afterLocalStdout('Connected'),
        },
      ])
    ).state,
    'failed',
  )
  assert.equal(
    (
      await runSequence([
        { outcome: 'completed', code: 0, stdout: beforeStdout },
        { outcome: 'completed', code: 0, stdout: '' },
        { outcome: 'completed', code: 0, stdout: beforeStdout },
      ])
    ).state,
    'failed',
  )

  // after unexpected state (not connected / authenticated / authentication-required)
  assert.equal(
    (
      await runSequence([
        { outcome: 'completed', code: 0, stdout: beforeStdout },
        { outcome: 'completed', code: 0, stdout: '' },
        {
          outcome: 'completed',
          code: 0,
          stdout: afterLocalStdout('Disabled'),
        },
      ])
    ).state,
    'failed',
  )

  // Happy path with timeout clamping and signal forwarding
  const controller = new AbortController()
  const success = await runSequence(
    [
      { outcome: 'completed', code: 0, stdout: beforeStdout },
      { outcome: 'completed', code: 0, stdout: '' },
      {
        outcome: 'completed',
        code: 0,
        stdout: afterLocalStdout('Needs authentication'),
      },
    ],
    { timeoutMs: 45_000 },
    controller.signal,
  )
  assert.equal(success.state, 'authentication-required')
  assert.equal(success.calls.length, 3)
  assert.deepEqual(success.calls[0]?.invocation, {
    command: 'claude',
    args: ['mcp', 'get', 'feet-slack'],
  })
  assert.deepEqual(success.calls[1]?.invocation, {
    command: 'claude',
    args: [
      'mcp',
      'add',
      '--scope',
      'local',
      '--transport',
      'http',
      '--client-id',
      SLACK_CLIENT_ID,
      '--callback-port',
      '3118',
      'feet-slack',
      'https://mcp.slack.com/mcp',
    ],
  })
  assert.deepEqual(success.calls[2]?.invocation, {
    command: 'claude',
    args: ['mcp', 'get', 'feet-slack'],
  })
  assert.equal(success.calls[0]?.config.timeoutMs, 15_000)
  assert.equal(success.calls[0]?.config.signal, controller.signal)
})

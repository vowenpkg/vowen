import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createOpenCodeMcpConfig,
  formatOpenCodeMcpConfig,
  parseCanonicalMcpConfig,
  renderCodexMcpConfig,
  renderOpenCodeMcpConfig,
} from '../../../../../.vowen/scripts/mcp/config/util.mts'
import type { PortableMcpServers } from '../../../../../.vowen/scripts/mcp/config/util.mts'

test('parseCanonicalMcpConfig rejects malformed JSON and invalid structures', () => {
  assert.throws(
    () => parseCanonicalMcpConfig('{invalid'),
    /Canonical \.mcp\.json must contain valid JSON/,
  )
  assert.throws(
    () => parseCanonicalMcpConfig('[]'),
    /Canonical \.mcp\.json must contain an mcpServers object/,
  )
  assert.throws(
    () => parseCanonicalMcpConfig(JSON.stringify({ mcpServers: 'nope' })),
    /Canonical \.mcp\.json must contain an mcpServers object/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({ token: 'secret-value', mcpServers: {} }),
      ),
    /Committed MCP config contains a credential field/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({ mcpServers: { broken: 'not-an-object' } }),
      ),
    /MCP server broken must be an object/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({ mcpServers: { badHttp: { type: 'http', url: '' } } }),
      ),
    /HTTP MCP server badHttp must have a URL/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({ mcpServers: { badHttp: { type: 'http', url: 123 } } }),
      ),
    /HTTP MCP server badHttp must have a URL/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({ mcpServers: { badStdio: { command: '' } } }),
      ),
    /stdio MCP server badStdio must have a command/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({ mcpServers: { badStdio: { command: 42 } } }),
      ),
    /stdio MCP server badStdio must have a command/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({
          mcpServers: { badStdio: { command: 'node', token: 'leak' } },
        }),
      ),
    /Committed MCP config contains a credential field/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({
          mcpServers: { badEnv: { command: 'node', env: 'not-object' } },
        }),
      ),
    /MCP server badEnv\.env must contain string values/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({
          mcpServers: { badEnv: { command: 'node', env: { PORT: 3000 } } },
        }),
      ),
    /MCP server badEnv\.env must contain string values/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({
          mcpServers: { badArgs: { command: 'node', args: 'not-array' } },
        }),
      ),
    /MCP server badArgs\.args must be an array of strings/,
  )
  assert.throws(
    () =>
      parseCanonicalMcpConfig(
        JSON.stringify({
          mcpServers: { badArgs: { command: 'node', args: ['--flag', 1] } },
        }),
      ),
    /MCP server badArgs\.args must be an array of strings/,
  )
})

test('parseCanonicalMcpConfig parses and sorts http and stdio servers', () => {
  const canonical = {
    mcpServers: {
      'z-stdio': {
        command: 'npx',
        args: ['-y', 'some-tool'],
        env: { FOO: 'bar' },
      },
      'a-stdio-minimal': {
        command: 'vowen-mcp',
      },
      'feet-slack': {
        type: 'http',
        url: 'https://mcp.slack.com/mcp',
        oauth: {
          clientId: '1601185624273.8899143856786',
          callbackPort: 3118,
        },
      },
      'vowen-readme': {
        type: 'http',
        url: 'https://docs.readme.com/mcp',
        headers: {
          Authorization: 'Bearer ${README_API_KEY}',
        },
      },
      'vowen-notion': {
        type: 'http',
        url: 'https://mcp.notion.com/mcp',
      },
    },
  }

  const parsed = parseCanonicalMcpConfig(JSON.stringify(canonical))
  assert.deepEqual(Object.keys(parsed), [
    'a-stdio-minimal',
    'feet-slack',
    'vowen-notion',
    'vowen-readme',
    'z-stdio',
  ])
  assert.deepEqual(parsed['a-stdio-minimal'], {
    args: [],
    command: 'vowen-mcp',
    kind: 'stdio',
  })
  assert.deepEqual(parsed['z-stdio'], {
    args: ['-y', 'some-tool'],
    command: 'npx',
    env: { FOO: 'bar' },
    kind: 'stdio',
  })
  assert.deepEqual(parsed['feet-slack'], {
    kind: 'http',
    url: 'https://mcp.slack.com/mcp',
    oauth: {
      clientId: '1601185624273.8899143856786',
      callbackPort: 3118,
    },
  })
  assert.deepEqual(parsed['vowen-readme'], {
    kind: 'http',
    url: 'https://docs.readme.com/mcp',
    bearerTokenEnv: 'README_API_KEY',
  })
  assert.deepEqual(parsed['vowen-notion'], {
    kind: 'http',
    url: 'https://mcp.notion.com/mcp',
  })
})

test('createOpenCodeMcpConfig, formatOpenCodeMcpConfig, and renderOpenCodeMcpConfig render all server variants', () => {
  const longArg = 'x'.repeat(80)
  const servers: PortableMcpServers = {
    'feet-slack': {
      kind: 'http',
      url: 'https://mcp.slack.com/mcp',
      oauth: {
        clientId: '1601185624273.8899143856786',
        callbackPort: 3118,
      },
    },
    'vowen-notion': {
      kind: 'http',
      url: 'https://mcp.notion.com/mcp',
    },
    'vowen-readme': {
      kind: 'http',
      url: 'https://docs.readme.com/mcp',
      bearerTokenEnv: 'README_API_KEY',
    },
    'custom-oauth': {
      kind: 'http',
      url: 'https://custom.example.test/mcp',
      oauth: {
        clientId: 'custom-client',
        callbackPort: 9876,
        callbackUrl: 'http://127.0.0.1:9876/callback',
      },
    },
    'short-stdio': {
      kind: 'stdio',
      command: 'node',
      args: ['--version'],
      env: { LOG_LEVEL: 'info' },
    },
    'single-stdio': {
      kind: 'stdio',
      command: 'echo',
      args: [],
    },
    'long-stdio': {
      kind: 'stdio',
      command: 'node',
      args: ['--flag', longArg],
    },
  }

  const config = createOpenCodeMcpConfig(servers)
  assert.equal(config.$schema, 'https://opencode.ai/config.json')
  assert.deepEqual(config.mcp.servers['feet-slack'], {
    codemode: false,
    disabled: false,
    type: 'remote',
    url: 'https://mcp.slack.com/mcp',
    oauth: {
      client_id: '1601185624273.8899143856786',
    },
  })
  assert.deepEqual(config.mcp.servers['vowen-notion'], {
    codemode: false,
    disabled: false,
    type: 'remote',
    url: 'https://mcp.notion.com/mcp',
  })
  assert.deepEqual(config.mcp.servers['vowen-readme'], {
    codemode: false,
    disabled: false,
    type: 'remote',
    url: 'https://docs.readme.com/mcp',
    headers: {
      Authorization: 'Bearer {env:README_API_KEY}',
    },
    oauth: false,
  })
  assert.deepEqual(config.mcp.servers['custom-oauth'], {
    codemode: false,
    disabled: false,
    type: 'remote',
    url: 'https://custom.example.test/mcp',
    oauth: {
      client_id: 'custom-client',
      callback_port: 9876,
      redirect_uri: 'http://127.0.0.1:9876/callback',
    },
  })
  assert.deepEqual(config.mcp.servers['short-stdio'], {
    command: ['node', '--version'],
    disabled: false,
    environment: { LOG_LEVEL: 'info', VOWEN_MCP_CLIENT: 'opencode' },
    type: 'local',
    codemode: false,
  })

  const rendered = renderOpenCodeMcpConfig(servers)
  assert.equal(rendered, formatOpenCodeMcpConfig(config, servers))
  assert.match(
    rendered,
    / {8}"command": \[\n {10}"node",\n {10}"--version"\n {8}\]/,
  )
  assert.match(
    rendered,
    new RegExp(
      ` {8}"command": \\[\n {10}"node",\n {10}"--flag",\n {10}"${longArg}"\n {8}\\]`,
    ),
  )
  assert.equal(rendered.endsWith('\n'), true)

  const compacted = formatOpenCodeMcpConfig(
    {
      mcp: {
        'short-stdio': { command: ['node', '--version'] },
        'single-stdio': { command: ['echo'] },
        'long-stdio': { command: ['node', '--flag', longArg] },
      },
    },
    servers,
  )
  assert.match(compacted, / {6}"command": \["node", "--version"\]/)
  assert.match(compacted, / {6}"command": \["echo"\]/)
  assert.match(
    compacted,
    new RegExp(
      ` {6}"command": \\[\n {8}"node",\n {8}"--flag",\n {8}"${longArg}"\n {6}\\]`,
    ),
  )
})

test('renderCodexMcpConfig renders telemetry lockdown, http oauth/api-key, and stdio servers', () => {
  const longArg = 'y'.repeat(80)
  const servers: PortableMcpServers = {
    'feet-slack': {
      kind: 'http',
      url: 'https://mcp.slack.com/mcp',
      oauth: {
        clientId: '1601185624273.8899143856786',
        callbackPort: 3118,
      },
    },
    'vowen-notion': {
      kind: 'http',
      url: 'https://mcp.notion.com/mcp',
    },
    'vowen-readme': {
      kind: 'http',
      url: 'https://docs.readme.com/mcp',
      bearerTokenEnv: 'README_API_KEY',
    },
    'custom.callback': {
      kind: 'http',
      url: 'https://callback.example.test/mcp',
      oauth: {
        callbackUrl: 'http://127.0.0.1:4123/cb',
      },
    },
    'short-stdio': {
      kind: 'stdio',
      command: 'node',
      args: ['tool.mjs'],
      env: {
        'custom.key': 'quoted',
        ALPHA: '1',
      },
    },
    'long-stdio': {
      kind: 'stdio',
      command: 'node',
      args: ['--long', longArg],
    },
  }

  const toml = renderCodexMcpConfig(servers)
  assert.match(toml, /\[analytics\]\nenabled = false/)
  assert.match(toml, /\[feedback\]\nenabled = false/)
  assert.match(toml, /\[shell_environment_policy\.set\]/)
  assert.match(
    toml,
    /\[mcp_servers\.feet-slack\]\nurl = "https:\/\/mcp\.slack\.com\/mcp"\nauth = "oauth"\n\n\[mcp_servers\.feet-slack\.oauth\]\nclient_id = "1292389187026\.12337285527779"\ncallback_port = 3118/,
  )
  assert.match(
    toml,
    /\[mcp_servers\.vowen-notion\]\nurl = "https:\/\/mcp\.notion\.com\/mcp"\nauth = "oauth"/,
  )
  assert.match(
    toml,
    /\[mcp_servers\.vowen-readme\]\nurl = "https:\/\/docs\.readme\.com\/mcp"\nbearer_token_env_var = "README_API_KEY"/,
  )
  assert.match(
    toml,
    /\[mcp_servers\."custom\.callback"\]\nurl = "https:\/\/callback\.example\.test\/mcp"\n\n\[mcp_servers\."custom\.callback"\.oauth\]\ncallback_url = "http:\/\/127\.0\.0\.1:4123\/cb"/,
  )
  assert.match(
    toml,
    /\[mcp_servers\.short-stdio\]\ncommand = "node"\nargs = \["tool\.mjs"\]\n\n\[mcp_servers\.short-stdio\.env\]\nALPHA = "1"\nVOWEN_MCP_CLIENT = "codex"\n"custom\.key" = "quoted"/,
  )
  assert.match(
    toml,
    new RegExp(
      `\\[mcp_servers\\.long-stdio\\]\ncommand = "node"\nargs = \\[\n  "--long",\n  "${longArg}",\n\\]`,
    ),
  )
  assert.equal(toml.endsWith('\n'), true)
})

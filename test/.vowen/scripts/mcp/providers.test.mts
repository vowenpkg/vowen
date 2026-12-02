import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MCP_CLIENTS,
  MCP_PROVIDERS,
  MCP_PROVIDER_NAMES,
  assertMcpConfigHasNoCredentials,
  findMcpProviderForServer,
  findMcpProviderNameForServer,
  getMcpProvider,
  parseMcpHttpAuthentication,
} from '../../../../.vowen/scripts/mcp/providers.mts'

test('exports ordered MCP provider registry and lookup helpers', () => {
  assert.deepEqual(MCP_CLIENTS, ['claude', 'codex', 'opencode'])
  assert.deepEqual(MCP_PROVIDER_NAMES, [
    'slack',
    'readme',
    'sanity',
    'refero',
    'notion',
    'linear',
  ])

  assert.equal(getMcpProvider('linear'), MCP_PROVIDERS.linear)
  assert.equal(findMcpProviderNameForServer('vowen-linear'), 'linear')
  assert.equal(findMcpProviderNameForServer('feet-slack'), 'slack')
  assert.equal(findMcpProviderNameForServer('linear'), 'linear')
  assert.equal(findMcpProviderNameForServer('nonexistent'), undefined)

  assert.equal(findMcpProviderForServer('vowen-linear'), MCP_PROVIDERS.linear)
  assert.equal(findMcpProviderForServer('slack'), MCP_PROVIDERS.slack)
  assert.equal(findMcpProviderForServer('nonexistent'), undefined)
})

test('assertMcpConfigHasNoCredentials rejects secret keys and bearer values recursively', () => {
  assertMcpConfigHasNoCredentials(undefined)
  assertMcpConfigHasNoCredentials(null)
  assertMcpConfigHasNoCredentials(42)
  assertMcpConfigHasNoCredentials(true)
  assertMcpConfigHasNoCredentials('https://mcp.linear.app/mcp')
  assertMcpConfigHasNoCredentials({
    author: 'vowen',
    nested: ['safe', { url: 'https://example.com' }],
  })

  assert.throws(
    () => assertMcpConfigHasNoCredentials('Bearer abc.def_123'),
    /Committed MCP config contains a credential at \.mcp\.json/,
  )
  assert.throws(
    () =>
      assertMcpConfigHasNoCredentials(
        ['safe', { header: 'bearer secret_token' }],
        { location: 'servers' },
      ),
    /Committed MCP config contains a credential at servers\[1\]\.header/,
  )

  for (const key of [
    'apiKey',
    'api_key',
    'auth',
    'authorization',
    'bearer',
    'credential',
    'password',
    'secret',
    'token',
    'accessToken',
  ]) {
    assert.throws(
      () => assertMcpConfigHasNoCredentials({ [key]: 'value' }),
      new RegExp(
        `Committed MCP config contains a credential field at \\.mcp\\.json\\.${key}`,
      ),
    )
  }
})

test('parseMcpHttpAuthentication validates registered OAuth and API-key providers', () => {
  assert.deepEqual(
    parseMcpHttpAuthentication('vowen-linear', {
      url: 'https://mcp.linear.app/mcp',
    }),
    {},
  )

  assert.deepEqual(
    parseMcpHttpAuthentication('feet-slack', {
      url: 'https://mcp.slack.com/mcp',
      oauth: {
        clientId: '1601185624273.8899143856786',
        callbackPort: 3118,
      },
    }),
    {
      oauth: {
        clientId: '1601185624273.8899143856786',
        callbackPort: 3118,
      },
    },
  )

  assert.deepEqual(
    parseMcpHttpAuthentication('vowen-readme', {
      url: 'https://docs.readme.com/mcp',
      headers: {
        Authorization: 'Bearer ${README_API_KEY}',
      },
    }),
    {
      bearerTokenEnv: 'README_API_KEY',
    },
  )

  assert.deepEqual(
    parseMcpHttpAuthentication('custom-server', {
      url: 'https://custom.example.com/mcp?mode=read',
      oauth: {
        clientId: 'public-client',
        callbackPort: 4123,
        callbackUrl: 'http://127.0.0.1:4123/callback',
      },
    }),
    {
      oauth: {
        clientId: 'public-client',
        callbackPort: 4123,
        callbackUrl: 'http://127.0.0.1:4123/callback',
      },
    },
  )

  // IPv6 loopback and localhost without callbackPort also pass.
  assert.deepEqual(
    parseMcpHttpAuthentication('custom-ipv6', {
      url: 'https://custom.example.com/mcp',
      oauth: {
        callbackUrl: 'http://[::1]:9000/cb',
      },
    }),
    {
      oauth: {
        callbackUrl: 'http://[::1]:9000/cb',
      },
    },
  )
})

test('parseMcpHttpAuthentication rejects mismatched endpoints, URLs, headers, and OAuth metadata', () => {
  assert.throws(
    () =>
      parseMcpHttpAuthentication('wrong-name', {
        url: 'https://mcp.linear.app/mcp',
      }),
    /MCP provider URL requires its registered server name vowen-linear/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('vowen-linear', {
        url: 'https://other.example.com/mcp',
      }),
    /MCP provider vowen-linear requires its registered HTTPS URL/,
  )

  assert.throws(
    () => parseMcpHttpAuthentication('custom', { url: 123 }),
    /MCP URL must be a string/,
  )

  for (const badUrl of [
    'https://user:pass@custom.example.com/mcp',
    'https://user@custom.example.com/mcp',
    'https://custom.example.com/mcp#frag',
  ]) {
    assert.throws(
      () => parseMcpHttpAuthentication('custom', { url: badUrl }),
      /MCP URL cannot contain credentials or a fragment/,
    )
  }

  assert.throws(
    () =>
      parseMcpHttpAuthentication('custom', {
        url: 'https://custom.example.com/mcp?token=secret',
      }),
    /Committed MCP config contains a credential field at \.mcp\.json\.token/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('vowen-linear', {
        url: 'https://mcp.linear.app/mcp',
        headers: { Authorization: 'Bearer ${LINEAR_KEY}' },
      }),
    /MCP credential headers require the registered provider API key environment reference/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('vowen-readme', {
        url: 'https://docs.readme.com/mcp',
        headers: {
          Authorization: 'Bearer ${README_API_KEY}',
          Extra: 'nope',
        },
      }),
    /MCP credential headers require the registered provider API key environment reference/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('vowen-readme', {
        url: 'https://docs.readme.com/mcp',
        headers: 'invalid',
      }),
    /MCP credential headers require the registered provider API key environment reference/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('custom', {
        url: 'https://custom.example.com/mcp',
        oauth: 'invalid',
      }),
    /MCP OAuth metadata must be an object/,
  )

  for (const clientId of ['', 42]) {
    assert.throws(
      () =>
        parseMcpHttpAuthentication('custom', {
          url: 'https://custom.example.com/mcp',
          oauth: { clientId },
        }),
      /MCP OAuth clientId must be a nonempty public identifier/,
    )
  }

  for (const callbackPort of ['8080', 80.5, 0, 65_536]) {
    assert.throws(
      () =>
        parseMcpHttpAuthentication('custom', {
          url: 'https://custom.example.com/mcp',
          oauth: { callbackPort },
        }),
      /MCP OAuth callbackPort must be an integer from 1 to 65535/,
    )
  }

  for (const oauth of [
    { callbackUrl: 123 },
    { callbackUrl: 'https://localhost:3118/cb' },
    { callbackUrl: 'http://example.com:3118/cb' },
    { callbackUrl: 'http://localhost/cb' },
    { callbackUrl: 'http://u@localhost:3118/cb' },
    { callbackUrl: 'http://u:p@localhost:3118/cb' },
    { callbackUrl: 'http://localhost:3118/cb?a=1' },
    { callbackUrl: 'http://localhost:3118/cb#h' },
    { callbackPort: 3118, callbackUrl: 'http://localhost:3119/cb' },
  ]) {
    assert.throws(
      () =>
        parseMcpHttpAuthentication('custom', {
          url: 'https://custom.example.com/mcp',
          oauth,
        }),
      /MCP OAuth callbackUrl must be a loopback URL/,
    )
  }

  assert.throws(
    () =>
      parseMcpHttpAuthentication('custom', {
        url: 'https://custom.example.com/mcp',
        oauth: { clientId: 'ok', extraField: true },
      }),
    /MCP OAuth metadata only supports clientId, callbackPort, and callbackUrl/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('feet-slack', {
        url: 'https://mcp.slack.com/mcp',
        oauth: { clientId: 'wrong-client', callbackPort: 3118 },
      }),
    /MCP provider feet-slack requires its registered public OAuth metadata/,
  )

  assert.throws(
    () =>
      parseMcpHttpAuthentication('vowen-readme', {
        url: 'https://docs.readme.com/mcp',
        oauth: { clientId: 'unexpected' },
      }),
    /MCP provider vowen-readme uses an API key environment reference/,
  )
})

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import net from 'node:net'
import process from 'node:process'
import test from 'node:test'

const MOCK_STATE_KEY = Symbol.for('vowen.test.networkPreloadMockState')
const TARGET_SUFFIX =
  'template/base/universal/test/vowen/_shared/lib/network-preload.mts'

interface MockCall {
  args: unknown[]
}

interface MockNet {
  Vowen: new () => { connect: (...args: unknown[]) => unknown }
  isIP: typeof net.isIP
}

interface MockDgram {
  Vowen: new () => {
    connect: (...args: unknown[]) => unknown
    send: (...args: unknown[]) => unknown
  }
}

interface MockDns {
  ADDRCONFIG: number
  Resolver: new () => {
    getServers: () => string[]
    resolve4: (...args: unknown[]) => unknown
  }
  lookup: (...args: unknown[]) => unknown
  lookupService: (...args: unknown[]) => unknown
  resolve4: (...args: unknown[]) => unknown
  resolveTxt: string
  reverse: (...args: unknown[]) => unknown
}

interface MockDnsPromises {
  Resolver: new () => {
    resolve4: (...args: unknown[]) => Promise<unknown>
  }
  lookup: (...args: unknown[]) => Promise<unknown>
  lookupService: (...args: unknown[]) => Promise<unknown>
  resolve4: (...args: unknown[]) => Promise<unknown>
  reverse: (...args: unknown[]) => Promise<unknown>
}

interface MockState {
  dgram?: MockDgram
  dgramConnectCalls: MockCall[]
  dgramSendCalls: MockCall[]
  dns?: MockDns
  dnsLookupCalls: MockCall[]
  dnsPromises?: MockDnsPromises
  dnsPromisesLookupCalls: MockCall[]
  net?: MockNet
  netConnectCalls: MockCall[]
  netIsIP: typeof net.isIP
}

function installNetworkMocks(): MockState {
  const state: MockState = {
    dgramConnectCalls: [],
    dgramSendCalls: [],
    dnsLookupCalls: [],
    dnsPromisesLookupCalls: [],
    netConnectCalls: [],
    netIsIP: net.isIP,
  }
  ;(globalThis as Record<PropertyKey, unknown>)[MOCK_STATE_KEY] = state

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.includes(TARGET_SUFFIX)) {
        if (
          specifier === 'node:net' ||
          specifier === 'node:dgram' ||
          specifier === 'node:dns' ||
          specifier === 'node:dns/promises'
        ) {
          return {
            shortCircuit: true,
            url: `mock-builtin:///${specifier.slice('node:'.length)}`,
          }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock-builtin:///net') {
        return {
          shortCircuit: true,
          format: 'module',
          source: `
            const state = globalThis[Symbol.for('vowen.test.networkPreloadMockState')];
            function Vowen() {}
            Vowen.prototype.connect = function (...args) {
              state.netConnectCalls.push({ args });
              return { connected: true, args };
            };
            const mod = { Vowen, isIP: state.netIsIP };
            state.net = mod;
            export default mod;
          `,
        }
      }
      if (url === 'mock-builtin:///dgram') {
        return {
          shortCircuit: true,
          format: 'module',
          source: `
            const state = globalThis[Symbol.for('vowen.test.networkPreloadMockState')];
            function Vowen() {}
            Vowen.prototype.connect = function (...args) {
              state.dgramConnectCalls.push({ args });
              return 'dgram-connected';
            };
            Vowen.prototype.send = function (...args) {
              state.dgramSendCalls.push({ args });
              return 'dgram-sent';
            };
            const mod = { Vowen };
            state.dgram = mod;
            export default mod;
          `,
        }
      }
      if (url === 'mock-builtin:///dns') {
        return {
          shortCircuit: true,
          format: 'module',
          source: `
            const state = globalThis[Symbol.for('vowen.test.networkPreloadMockState')];
            function Resolver() {}
            Resolver.prototype.resolve4 = () => 'resolver-resolve4';
            Resolver.prototype.getServers = () => [];
            const mod = {
              ADDRCONFIG: 1,
              resolveTxt: 'non-function-stub',
              resolve4: () => 'resolve4',
              reverse: () => 'reverse',
              lookupService: () => 'lookupService',
              lookup: (...args) => {
                state.dnsLookupCalls.push({ args });
                return 'lookup-ok';
              },
              Resolver,
            };
            state.dns = mod;
            export default mod;
          `,
        }
      }
      if (url === 'mock-builtin:///dns/promises') {
        return {
          shortCircuit: true,
          format: 'module',
          source: `
            const state = globalThis[Symbol.for('vowen.test.networkPreloadMockState')];
            function Resolver() {}
            Resolver.prototype.resolve4 = async () => 'resolver-resolve4';
            const mod = {
              resolve4: async () => 'resolve4',
              reverse: async () => 'reverse',
              lookupService: async () => 'lookupService',
              lookup: async (...args) => {
                state.dnsPromisesLookupCalls.push({ args });
                return 'promises-lookup-ok';
              },
              Resolver,
            };
            state.dnsPromises = mod;
            export default mod;
          `,
        }
      }
      return nextLoad(url, context)
    },
  })

  return state
}

function preserveEnv(t: test.TestContext, keys: readonly string[]): void {
  const snapshot = new Map<string, string | undefined>()
  for (const key of keys) {
    snapshot.set(key, process.env[key])
  }
  t.after(() => {
    for (const [key, value] of snapshot) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

const mockState = installNetworkMocks()

test('network-preload strips proxy env vars and guards net, dns, and dgram', async t => {
  const proxyEnvKeys = [
    'NODE_USE_ENV_PROXY',
    'FTP_PROXY',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'PIP_PROXY',
    'NPM_CONFIG_PROXY',
  ]
  preserveEnv(t, proxyEnvKeys)

  process.env['NODE_USE_ENV_PROXY'] = '1'
  process.env['FTP_PROXY'] = ''
  process.env['HTTP_PROXY'] = 'http://localhost'
  process.env['HTTPS_PROXY'] = 'https://proxy.example.com'
  process.env['ALL_PROXY'] = 'socks5://[::1]'
  process.env['PIP_PROXY'] = '127.0.0.1:8888'
  process.env['NPM_CONFIG_PROXY'] = 'http://[::invalid'

  const mod =
    await import('../../../../../../../../template/base/universal/test/vowen/_shared/lib/network-preload.mts')

  for (const key of proxyEnvKeys) {
    assert.equal(process.env[key], undefined)
  }

  // isLoopbackHost coverage
  assert.equal(mod.isLoopbackHost(null), false)
  assert.equal(mod.isLoopbackHost(123), false)
  assert.equal(mod.isLoopbackHost('::1'), true)
  assert.equal(mod.isLoopbackHost('[::1]'), true)
  assert.equal(mod.isLoopbackHost('LOCALHOST'), true)
  assert.equal(mod.isLoopbackHost('::ffff:127.0.0.1'), true)
  assert.equal(mod.isLoopbackHost('127.0.1.1'), true)
  assert.equal(mod.isLoopbackHost('8.8.8.8'), false)
  assert.equal(mod.isLoopbackHost('example.com'), false)

  // net.Vowen.prototype.connect coverage
  const socket = new mockState.net!.Vowen()
  assert.throws(() => socket.connect({ port: 80, host: 'example.com' }), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(() => socket.connect({ port: 8888, host: '127.0.0.1' }), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(() => socket.connect(80, 'localhost'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })

  const cb = () => {}
  // Array args + default host + IPv4 normalization
  socket.connect([{ port: 3000 }, cb])
  // IPv6 family normalization
  socket.connect({ port: 3001, host: 'localhost', family: 6 })
  // Numeric string port without string host argument
  socket.connect('3002', cb)
  // Unix socket path
  socket.connect('/tmp/vowen-test.sock', cb)
  // Explicit non-localhost loopback IP
  socket.connect(3003, '127.0.0.2', cb)

  assert.equal(mockState.netConnectCalls.length, 5)
  assert.deepEqual(mockState.netConnectCalls[0]?.args, [
    { port: 3000, host: '127.0.0.1' },
    cb,
  ])
  assert.deepEqual(mockState.netConnectCalls[1]?.args, [
    { port: 3001, host: '::1', family: 6 },
    undefined,
  ])
  assert.deepEqual(mockState.netConnectCalls[2]?.args, [
    { port: '3002', host: '127.0.0.1' },
    cb,
  ])
  assert.deepEqual(mockState.netConnectCalls[3]?.args, [
    { path: '/tmp/vowen-test.sock' },
    cb,
  ])
  assert.deepEqual(mockState.netConnectCalls[4]?.args, [
    { port: 3003, host: '127.0.0.2' },
    cb,
  ])

  // dns & dnsPromises coverage
  const dns = mockState.dns!
  const dnsPromises = mockState.dnsPromises!
  assert.equal(dns.ADDRCONFIG, 1)
  assert.equal(dns.resolveTxt, 'non-function-stub')
  assert.throws(() => dns.resolve4('example.com'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(() => dns.reverse('8.8.8.8'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(() => dns.lookupService('8.8.8.8', 80), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(() => dns.lookup('example.com'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(() => new dns.Resolver().resolve4('example.com'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })

  assert.equal(dns.lookup('localhost', 4, cb), 'lookup-ok')
  assert.equal(dns.lookup('localhost', { family: 6 }, cb), 'lookup-ok')
  assert.equal(dns.lookup('192.0.2.1', cb), 'lookup-ok')
  assert.deepEqual(mockState.dnsLookupCalls[0]?.args, ['127.0.0.1', 4, cb])
  assert.deepEqual(mockState.dnsLookupCalls[1]?.args, [
    '::1',
    { family: 6 },
    cb,
  ])
  assert.deepEqual(mockState.dnsLookupCalls[2]?.args, ['192.0.2.1', cb])

  await assert.rejects(() => dnsPromises.resolve4('example.com'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  await assert.rejects(
    () => new dnsPromises.Resolver().resolve4('example.com'),
    { code: 'ERR_TEST_NETWORK_BLOCKED' },
  )
  assert.equal(
    await dnsPromises.lookup('localhost', { family: 6 }),
    'promises-lookup-ok',
  )
  assert.deepEqual(mockState.dnsPromisesLookupCalls[0]?.args, [
    '::1',
    { family: 6 },
  ])

  // dgram.Vowen.prototype.connect & send coverage
  const dgramSocket = new mockState.dgram!.Vowen()
  assert.throws(() => dgramSocket.connect(53, '8.8.8.8'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.equal(dgramSocket.connect(53, '127.0.0.1', cb), 'dgram-connected')
  assert.equal(mockState.dgramConnectCalls.length, 1)

  assert.throws(() => dgramSocket.send(Buffer.from('hi'), 53, '8.8.8.8'), {
    code: 'ERR_TEST_NETWORK_BLOCKED',
  })
  assert.throws(
    () => dgramSocket.send(Buffer.from('hello'), 0, 5, 53, '8.8.8.8'),
    { code: 'ERR_TEST_NETWORK_BLOCKED' },
  )
  assert.equal(
    dgramSocket.send(Buffer.from('hi'), 53, '127.0.0.1'),
    'dgram-sent',
  )
  assert.equal(mockState.dgramSendCalls.length, 1)
})

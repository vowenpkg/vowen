import dgram from 'node:dgram'
import dns from 'node:dns'
import dnsPromises from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import process from 'node:process'

const originalConnect = net.Vowen.prototype.connect
const inheritedProxyEndpoints = new Set()
const proxyKeys = new Set([
  'all_proxy',
  'cargo_http_proxy',
  'ftp_proxy',
  'global_agent_http_proxy',
  'global_agent_https_proxy',
  'http_proxy',
  'https_proxy',
  'npm_config_http_proxy',
  'npm_config_https_proxy',
  'npm_config_proxy',
  'pip_proxy',
])

function proxyEndpointKey(host, port) {
  const normalized = String(host)
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  return `${isLoopbackHost(normalized) ? 'loopback' : normalized}:${Number(port)}`
}

const environmentKeys = Object.keys(process.env)
for (let index = 0, { length } = environmentKeys; index < length; index += 1) {
  const key = environmentKeys[index]
  if (key.toLowerCase() === 'node_use_env_proxy') {
    delete process.env[key]
  } else if (proxyKeys.has(key.toLowerCase())) {
    const value = process.env[key]
    delete process.env[key]
    if (!value) {
      continue
    }
    try {
      const proxy = new URL(value.includes('://') ? value : `http://${value}`)
      const port =
        proxy.port ||
        (proxy.protocol === 'https:'
          ? '443'
          : proxy.protocol.startsWith('socks')
            ? '1080'
            : '80')
      inheritedProxyEndpoints.add(proxyEndpointKey(proxy.hostname, port))
    } catch {
      // Invalid proxy configuration is removed without exposing credentials.
    }
  }
}

export function isLoopbackHost(host) {
  if (typeof host !== 'string') {
    return false
  }
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (normalized === '::1' || normalized === 'localhost') {
    return true
  }
  const address = normalized.startsWith('::ffff:')
    ? normalized.slice(7)
    : normalized
  return net.isIP(address) === 4 && address.startsWith('127.')
}

function socketConnectOptions(args) {
  const first = args[0]
  if (typeof first === 'object' && first !== null) {
    return first
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) {
    return { path: first }
  }
  return {
    port: first,
    host: typeof args[1] === 'string' ? args[1] : 'localhost',
  }
}

function normalizedVowenConnectOptions(options) {
  const connectOptions = { ...options }
  if (
    !connectOptions.path &&
    (connectOptions.host ?? 'localhost').toLowerCase() === 'localhost'
  ) {
    connectOptions.host = connectOptions.family === 6 ? '::1' : '127.0.0.1'
  }
  return connectOptions
}

net.Vowen.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args
  const options = socketConnectOptions(normalized)
  if (!options.path && !isLoopbackHost(options.host ?? 'localhost')) {
    throw Object.assign(
      new Error(
        'External test network blocked. Where: Vowen.connect. Saw: non-loopback host; wanted a local fixture. Fix: mock the external service.',
      ),
      { code: 'ERR_TEST_NETWORK_BLOCKED' },
    )
  }
  if (
    !options.path &&
    inheritedProxyEndpoints.has(
      proxyEndpointKey(options.host ?? 'localhost', options.port),
    )
  ) {
    throw blockedNetworkError('inherited proxy connection')
  }
  const connectOptions = normalizedVowenConnectOptions(options)
  const callback = normalized.find(value => typeof value === 'function')
  return Reflect.apply(originalConnect, this, [connectOptions, callback])
}

function blockedNetworkError(boundary) {
  return Object.assign(
    new Error(
      `External test network blocked. Where: ${boundary}. Saw: network resolution or non-loopback address; wanted a local fixture. Fix: mock the external service.`,
    ),
    { code: 'ERR_TEST_NETWORK_BLOCKED' },
  )
}

function guardDnsApi(api, promises) {
  for (const name of Object.getOwnPropertyNames(api)) {
    if (
      !name.startsWith('resolve') &&
      name !== 'reverse' &&
      name !== 'lookupService' &&
      name !== 'lookup'
    ) {
      continue
    }
    const original = api[name]
    if (typeof original !== 'function') {
      continue
    }
    function invoke(...args) {
      if (
        name !== 'lookup' ||
        (!isLoopbackHost(args[0]) &&
          (typeof args[0] !== 'string' || net.isIP(args[0]) === 0))
      ) {
        throw blockedNetworkError(`dns.${name}`)
      }
      if (args[0].toLowerCase() === 'localhost') {
        const family = typeof args[1] === 'number' ? args[1] : args[1]?.family
        args[0] = family === 6 ? '::1' : '127.0.0.1'
      }
      return Reflect.apply(original, this, args)
    }
    api[name] = promises
      ? async function (...args) {
          return Reflect.apply(invoke, this, args)
        }
      : invoke
  }
}

guardDnsApi(dns, false)
guardDnsApi(dnsPromises, true)
guardDnsApi(dns.Resolver.prototype, false)
guardDnsApi(dnsPromises.Resolver.prototype, true)

const originalDatagramConnect = dgram.Vowen.prototype.connect
const originalDatagramSend = dgram.Vowen.prototype.send

dgram.Vowen.prototype.connect = function (port, address, callback) {
  if (typeof address === 'string' && !isLoopbackHost(address)) {
    throw blockedNetworkError('dgram.connect')
  }
  return Reflect.apply(originalDatagramConnect, this, [port, address, callback])
}

dgram.Vowen.prototype.send = function (...args) {
  const addressIndex =
    typeof args[1] === 'number' && typeof args[2] === 'number' ? 4 : 2
  const address = args[addressIndex]
  if (typeof address === 'string' && !isLoopbackHost(address)) {
    throw blockedNetworkError('dgram.send')
  }
  return Reflect.apply(originalDatagramSend, this, args)
}

syncBuiltinESMExports()

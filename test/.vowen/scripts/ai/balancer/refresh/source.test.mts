import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

import {
  BALANCER_SOURCE_ROOT,
  balancerSourceFingerprint,
  balancerUpdatePolicy,
  validateBalancerSource,
} from '../../../../../../.vowen/scripts/ai/balancer/refresh/source.mts'
import type { BalancerSourceCache } from '../../../../../../.vowen/scripts/ai/balancer/refresh/source.mts'

function createTempSourceRepo(t: test.TestContext): {
  hooksDir: string
  proxyFile: string
  repoDir: string
  root: string
} {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-source-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))

  const root = path.join(repoDir, '.vowen', 'scripts')
  const balancerDir = path.join(root, 'ai', 'balancer')
  const hooksDir = path.join(repoDir, '.claude', 'hooks', 'vowen')
  mkdirSync(balancerDir, { recursive: true })
  mkdirSync(hooksDir, { recursive: true })

  const proxyFile = path.join(balancerDir, 'proxy.mts')
  writeFileSync(proxyFile, 'export const ok = true\n', 'utf8')
  writeFileSync(path.join(hooksDir, 'hook.mjs'), 'export const hook = 1\n')
  writeFileSync(path.join(repoDir, 'package.json'), '{"name":"test"}\n')
  return { hooksDir, proxyFile, repoDir, root }
}

test('balancerUpdatePolicy resolves auto, disable, and default notify', () => {
  assert.equal(balancerUpdatePolicy({ AI_BALANCER_UPDATE: 'auto' }), 'auto')
  assert.equal(
    balancerUpdatePolicy({ AI_BALANCER_UPDATE: 'disable' }),
    'disable',
  )
  assert.equal(balancerUpdatePolicy({ AI_BALANCER_UPDATE: 'notify' }), 'notify')
  assert.equal(balancerUpdatePolicy({ AI_BALANCER_UPDATE: 'other' }), 'notify')
  assert.equal(balancerUpdatePolicy({}), 'notify')
})

test('validateBalancerSource returns true for valid module, false for failing or invalid paths', async t => {
  assert.equal(path.isAbsolute(BALANCER_SOURCE_ROOT), true)

  const { proxyFile, root } = createTempSourceRepo(t)
  assert.equal(await validateBalancerSource({ root }), true)

  writeFileSync(proxyFile, 'throw new Error("broken module")\n', 'utf8')
  assert.equal(await validateBalancerSource({ root }), false)

  assert.equal(
    await validateBalancerSource({ root: path.join(root, 'missing') }),
    false,
  )

  const originalExecPath = process.execPath
  Object.defineProperty(process, 'execPath', {
    configurable: true,
    value: path.join(root, 'nonexistent-node'),
  })
  try {
    assert.equal(await validateBalancerSource({ root }), false)
  } finally {
    Object.defineProperty(process, 'execPath', {
      configurable: true,
      value: originalExecPath,
    })
  }
})

test('balancerSourceFingerprint hashes source trees, lockfiles, and uses cache', async t => {
  const { hooksDir, proxyFile, repoDir, root } = createTempSourceRepo(t)

  // Add ignored dirs and non-source extensions, plus extra source extensions and lockfile.
  mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(path.join(root, 'node_modules', 'pkg', 'a.js'), 'ignored\n')
  mkdirSync(path.join(root, '_dist'), { recursive: true })
  writeFileSync(path.join(root, '_dist', 'b.js'), 'ignored\n')
  writeFileSync(path.join(root, 'README.md'), 'ignored\n')
  writeFileSync(path.join(root, 'config.json'), '{"a":1}\n')
  writeFileSync(path.join(repoDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')

  const cache: BalancerSourceCache = new Map()
  const first = await balancerSourceFingerprint({ cache, root })
  assert.match(first, /^[a-f0-9]{64}$/)
  assert.equal(cache.size >= 4, true)

  // Second run hits cache entries with unchanged stamps.
  const second = await balancerSourceFingerprint({ cache, root })
  assert.equal(second, first)

  // Without cache option still produces identical digest.
  const noCache = await balancerSourceFingerprint({ root })
  assert.equal(noCache, first)

  // Changing a file in hooks changes the fingerprint.
  writeFileSync(path.join(hooksDir, 'hook.mjs'), 'export const hook = 2\n')
  const afterHookEdit = await balancerSourceFingerprint({ cache, root })
  assert.notEqual(afterHookEdit, first)

  // Changing proxy.mts changes the fingerprint.
  writeFileSync(proxyFile, 'export const ok = false\n')
  const afterProxyEdit = await balancerSourceFingerprint({ cache, root })
  assert.notEqual(afterProxyEdit, afterHookEdit)
})

test('balancerSourceFingerprint throws on empty root, symlinks, non-ENOENT lockfile errors, and mid-read changes', async t => {
  const emptyRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-empty-'))
  t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))
  const emptyRoot = path.join(emptyRepo, '.vowen', 'scripts')
  mkdirSync(emptyRoot, { recursive: true })

  await assert.rejects(
    () => balancerSourceFingerprint({ root: emptyRoot }),
    /No balancer source files found/,
  )

  const { proxyFile, repoDir, root } = createTempSourceRepo(t)
  const linkPath = path.join(root, 'link.mts')
  symlinkSync(proxyFile, linkPath)
  await assert.rejects(
    () => balancerSourceFingerprint({ root }),
    /Balancer source is not a regular file/,
  )
  rmSync(linkPath)

  // Symlinked lockfile triggers non-ENOENT error from balancerSourceStamp when cache is enabled.
  const lockLink = path.join(repoDir, 'pnpm-lock.yaml')
  symlinkSync(proxyFile, lockLink)
  await assert.rejects(
    () => balancerSourceFingerprint({ cache: new Map(), root }),
    /Balancer source is not a regular file/,
  )
  rmSync(lockLink)

  // Simulate file changing between initial stamp check and post-read stamp check.
  const fsPromises = process.getBuiltinModule('node:fs').promises
  const origLstat = fsPromises.lstat.bind(fsPromises)
  let proxyStats = 0
  const lstatMock = mock.method(
    fsPromises,
    'lstat',
    async (
      target: Parameters<typeof fsPromises.lstat>[0],
      opts?: Parameters<typeof fsPromises.lstat>[1],
    ) => {
      const info = await origLstat(target, opts as never)
      if (String(target) === proxyFile) {
        proxyStats += 1
        if (proxyStats === 2) {
          return {
            ...info,
            ctimeNs: BigInt(info.ctimeNs) + 1n,
            dev: info.dev,
            ino: info.ino,
            isFile: () => true,
            mtimeNs: info.mtimeNs,
            size: info.size,
          }
        }
      }
      return info
    },
  )
  t.after(() => lstatMock.mock.restore())

  await assert.rejects(
    () => balancerSourceFingerprint({ cache: new Map(), root }),
    /Balancer source changed while reading/,
  )
})

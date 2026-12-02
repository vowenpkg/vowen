import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeDelete } from '../../../../../../../../.vowen/scripts/fs/safe.mts'
import { afterEach, expect, test } from 'vitest'
import {
  activateManagedPnpm,
  prioritizeManagedBin,
} from '../../../../../../../../.vowen/scripts/setup/lib/pnpm-path.mts'
import {
  managedZshStartupContent,
  planManagedPnpmProbes,
} from '../../../../../../../../.vowen/scripts/setup/lib/pnpm-path-policy.mts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await safeDelete(root)
  }
})

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pnpm-path-policy-'))
  roots.push(root)
  const rackDir = path.join(root, 'rack')
  const binDir = path.join(root, 'bin')
  mkdirSync(rackDir)
  mkdirSync(binDir)
  const manifest = path.join(root, 'external-tools.json')
  const environment = {
    PATH: path.join(root, 'other-bin'),
    SHELL: '/bin/bash',
    ZDOTDIR: root,
  }
  return { root, rackDir, binDir, manifest, environment }
}

test('managed bin options put one entry ahead of an existing PATH', () => {
  const current = ['/brew/bin', '/managed/bin', '/usr/bin'].join(path.delimiter)
  expect(prioritizeManagedBin(current, { binDir: '/managed/bin' })).toBe(
    ['/managed/bin', '/brew/bin', '/usr/bin'].join(path.delimiter),
  )
})

const probeCases: Array<{
  platform: NodeJS.Platform
  rackDir: string
  binDir: string
  rackBinary: string
  wrapper: string
  wrapperShell: boolean
}> = [
  {
    platform: 'win32',
    rackDir: 'C:\\vowen\\rack',
    binDir: 'C:\\vowen\\bin',
    rackBinary: 'C:\\vowen\\rack\\pnpm.exe',
    wrapper: 'C:\\vowen\\bin\\pnpm.cmd',
    wrapperShell: true,
  },
  {
    platform: 'darwin',
    rackDir: '/vowen/rack',
    binDir: '/vowen/bin',
    rackBinary: '/vowen/rack/pnpm',
    wrapper: '/vowen/bin/pnpm',
    wrapperShell: false,
  },
  {
    platform: 'linux',
    rackDir: '/vowen/rack',
    binDir: '/vowen/bin',
    rackBinary: '/vowen/rack/pnpm',
    wrapper: '/vowen/bin/pnpm',
    wrapperShell: false,
  },
]

test.each(probeCases)(
  '$platform plans bounded native and wrapper probes',
  input => {
    const probes = planManagedPnpmProbes(
      input.platform,
      input.rackDir,
      input.binDir,
    )
    expect(probes).toEqual([
      {
        file: input.rackBinary,
        args: ['--version'],
        shell: false,
        timeout: 5000,
      },
      {
        file: input.wrapper,
        args: ['--version'],
        shell: input.wrapperShell,
        timeout: 5000,
      },
    ])
  },
)

test('zsh content keeps bytes and one managed block across repeated activation', () => {
  const file = '/home/test/.zprofile'
  const original = 'export KEEP_THIS=1\r\npath=(/brew/bin $path)\n'
  const activated = managedZshStartupContent(file, original)
  expect(activated.startsWith(original)).toBe(true)
  expect(managedZshStartupContent(file, activated)).toBe(activated)
  expect(activated.match(/# Vowen managed pnpm PATH/g)).toHaveLength(1)
})

test('zsh content preserves existing content when its final block is managed', () => {
  const file = '/home/test/.zprofile'
  const activated = managedZshStartupContent(file, 'export KEEP_THIS=1\n')
  const duplicate = activated + activated
  expect(managedZshStartupContent(file, duplicate)).toBe(duplicate)
})

test('zsh content moves the managed block after later user content', () => {
  const file = '/home/test/.zshrc'
  const first = managedZshStartupContent(file, 'export KEEP_THIS=1\n')
  const withLaterContent = first + 'export ADDED_LATER=1\n'
  const updated = managedZshStartupContent(file, withLaterContent)
  expect(updated).toContain('export KEEP_THIS=1\n')
  expect(updated).toContain('export ADDED_LATER=1\n')
  expect(updated.match(/# Vowen managed pnpm PATH/g)).toHaveLength(1)
  expect(updated.trimEnd().endsWith('fi')).toBe(true)
})

test('zsh content rejects a modified managed block with its file identity', () => {
  const file = '/home/test/.zshenv'
  expect(() =>
    managedZshStartupContent(file, '\n# Vowen managed pnpm PATH\nchanged\n'),
  ).toThrow(`Where: ${file}. Saw: modified managed PATH block`)
})

test('CI returns before reading configuration or writing startup files', () => {
  const config = fixture()
  expect(
    activateManagedPnpm({
      ci: true,
      environment: config.environment,
      home: config.root,
      manifest: path.join(config.root, 'missing.json'),
      platform: 'win32',
      rackDir: config.rackDir,
      binDir: config.binDir,
    }),
  ).toBeUndefined()
  expect(() => readFileSync(path.join(config.root, '.zshenv'))).toThrow()
  expect(() => readFileSync(path.join(config.root, '.zprofile'))).toThrow()
  expect(() => readFileSync(path.join(config.root, '.zshrc'))).toThrow()
})

test('activation rejects missing managed binaries from real filesystem state', () => {
  const config = fixture()
  writeFileSync(
    config.manifest,
    JSON.stringify({ tools: { pnpm: { version: '12.7.0' } } }),
  )
  expect(() =>
    activateManagedPnpm({
      environment: config.environment,
      manifest: config.manifest,
      platform: 'win32',
      rackDir: config.rackDir,
      binDir: config.binDir,
    }),
  ).toThrow(/pnpm\.exe.*missing or unreadable/u)
  expect(config.environment.PATH).toBe(path.join(config.root, 'other-bin'))
})

test('activation rejects a malformed pin manifest from the filesystem', () => {
  const config = fixture()
  writeFileSync(config.manifest, JSON.stringify({ tools: { pnpm: {} } }))
  expect(() =>
    activateManagedPnpm({
      environment: config.environment,
      manifest: config.manifest,
      platform: 'win32',
      rackDir: config.rackDir,
      binDir: config.binDir,
    }),
  ).toThrow(/no exact pnpm pin/u)
  expect(config.environment.PATH).toBe(path.join(config.root, 'other-bin'))
})

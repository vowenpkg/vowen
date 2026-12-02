import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as DefaultPackTarballModule from '../../../../../.vowen/scripts/registry/npm/default-pack-tarball.mts'
import type { ReleaseSubject } from '../../../../../.vowen/scripts/release/subject.mts'

interface MockState {
  binEolProblems: string[]
  events: string[]
  layout: { kind: 'multi' | 'single' }
  logs: Array<{ level: 'fail'; message: string }>
  manifest: Record<string, unknown> | undefined
  packWorkspaceResult: string | undefined
  pinTargets: Array<Record<string, unknown>>
  pnpmCommand: { args: string[]; command: string }
  rootPath: string
  runCaptureCalls: Array<{
    args: readonly string[]
    cmd: string
    cwd: string
    options: Record<string, unknown> | undefined
  }>
  runCaptureResult: { code: number; stdout: string }
  subject: ReleaseSubject
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-default-pack-'))
const MOCK_KEY = Symbol.for('vowen.test.defaultPackTarballMocks')

const defaultSubject: ReleaseSubject = {
  changelogPath: path.join(tempRoot, 'CHANGELOG.md'),
  dir: tempRoot,
  manifestPath: path.join(tempRoot, 'package.json'),
  name: '@vowen/demo',
  packDir: tempRoot,
  readmePath: path.join(tempRoot, 'README.md'),
  redirected: false,
  repository: 'https://github.com/vowen/demo',
  rootPath: tempRoot,
  version: '1.2.3',
}

const mockState: MockState = {
  binEolProblems: [],
  events: [],
  layout: { kind: 'single' },
  logs: [],
  manifest: { name: '@vowen/demo', version: '1.2.3' },
  packWorkspaceResult: undefined,
  pinTargets: [],
  pnpmCommand: {
    args: ['pack', '--config.ignore-scripts=true'],
    command: '/mock/pnpm',
  },
  rootPath: tempRoot,
  runCaptureCalls: [],
  runCaptureResult: { code: 0, stdout: '' },
  subject: defaultSubject,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/registry/npm/default-pack-tarball.mts',
  ),
).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:dpt-pin-readme',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export async function withPinnedReadme(target, fn) {
        state.events.push('pin')
        state.pinTargets.push(target)
        return await fn()
      }
    `,
  ],
  [
    'mock:dpt-pack-manifest',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export async function withPrunedPackManifest(dir, fn) {
        state.events.push('prune:' + dir)
        return await fn()
      }
    `,
  ],
  [
    'mock:dpt-staged-workspace',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export async function packWorkspaceMemberTarball(layout, name, version, opts) {
        state.events.push('workspace:' + name + '@' + version)
        return state.packWorkspaceResult
      }
    `,
  ],
  [
    'mock:dpt-workspace',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export function readManifest() {
        return state.manifest
      }
      export function resolveNpmWorkspaceLayout() {
        return state.layout
      }
    `,
  ],
  [
    'mock:dpt-bin-eol',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export async function checkPackageBinEol() {
        return state.binEolProblems
      }
    `,
  ],
  [
    'mock:dpt-subject',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export function resolveReleaseSubject() {
        return state.subject
      }
    `,
  ],
  [
    'mock:dpt-pnpm-command',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export function resolvePnpmCommand(args) {
        return { command: state.pnpmCommand.command, args }
      }
    `,
  ],
  [
    'mock:dpt-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.defaultPackTarballMocks')]
      export const logger = {
        fail: message => state.logs.push({ level: 'fail', message }),
      }
      export const rootPath = state.rootPath
      export async function runCapture(cmd, args, cwd, options) {
        state.events.push('capture')
        state.runCaptureCalls.push({ args: [...args], cmd, cwd, options })
        return state.runCaptureResult
      }
    `,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const mapping: Record<string, string> = {
        '../pin-readme.mts': 'mock:dpt-pin-readme',
        './pack-manifest.mts': 'mock:dpt-pack-manifest',
        './staged-workspace.mts': 'mock:dpt-staged-workspace',
        './workspace.mts': 'mock:dpt-workspace',
        './pack-bin-attributes.mts': 'mock:dpt-bin-eol',
        '../../release/subject.mts': 'mock:dpt-subject',
        '../../process/pnpm-command.mts': 'mock:dpt-pnpm-command',
        '../shared.mts': 'mock:dpt-shared',
      }
      const mapped = mapping[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { defaultPackTarball, pinTargetFor } =
  (await import('../../../../../.vowen/scripts/registry/npm/default-pack-tarball.mts')) as typeof DefaultPackTarballModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.binEolProblems = []
  mockState.events = []
  mockState.layout = { kind: 'single' }
  mockState.logs = []
  mockState.manifest = { name: '@vowen/demo', version: '1.2.3' }
  mockState.packWorkspaceResult = undefined
  mockState.pinTargets = []
  mockState.runCaptureCalls = []
  mockState.runCaptureResult = { code: 0, stdout: '' }
  mockState.subject = { ...defaultSubject }
}

test('pinTargetFor computes relative readme path from subject rootPath', () => {
  const target = pinTargetFor({
    ...defaultSubject,
    readmePath: path.join(tempRoot, 'packages', 'sub', 'README.md'),
  })
  assert.deepEqual(target, {
    readmePath: path.join('packages', 'sub', 'README.md'),
    repository: 'https://github.com/vowen/demo',
    rootPath: tempRoot,
    version: '1.2.3',
  })
})

test('defaultPackTarball delegates to packWorkspaceMemberTarball in multi-package workspaces', async () => {
  resetMocks()
  mockState.layout = { kind: 'multi' }
  mockState.packWorkspaceResult = '/tmp/member-1.2.3.tgz'

  const result = await defaultPackTarball('@vowen/member', '1.2.3', {
    env: { CUSTOM: '1' },
    root: tempRoot,
  })
  assert.equal(result, '/tmp/member-1.2.3.tgz')
  assert.deepEqual(mockState.events, ['workspace:@vowen/member@1.2.3'])
})

test('defaultPackTarball refuses cross-repo packs, unreadable manifests, and bin EOL problems', async () => {
  resetMocks()
  assert.equal(await defaultPackTarball('@vowen/other', '1.2.3'), undefined)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Refusing to pack @vowen\/other@1\.2\.3/,
  )

  resetMocks()
  mockState.manifest = undefined
  assert.equal(await defaultPackTarball('@vowen/demo', '1.2.3'), undefined)
  assert.match(mockState.logs[0]?.message ?? '', /package\.json is unreadable/)

  resetMocks()
  mockState.binEolProblems = ['bin/cli.js']
  assert.equal(await defaultPackTarball('@vowen/demo', '1.2.3'), undefined)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /must resolve to eol=lf.*cli\.js/,
  )
})

test('defaultPackTarball packs inside pin + manifest-prune wrappers and locates tarball in packDir or root', async () => {
  resetMocks()
  const subDir = path.join(tempRoot, 'sub-pack')
  mkdirSync(subDir, { recursive: true })
  const packDirTarball = path.join(subDir, 'vowen-demo-1.2.3.tgz')
  writeFileSync(packDirTarball, 'tgz')
  mockState.subject = { ...defaultSubject, dir: subDir, packDir: subDir }

  const fromPackDir = await defaultPackTarball('@vowen/demo', '1.2.3', {
    env: { NPM_CONFIG_DRY_RUN: 'true' },
    root: tempRoot,
  })
  assert.equal(fromPackDir, packDirTarball)
  assert.deepEqual(mockState.events, ['pin', `prune:${subDir}`, 'capture'])
  assert.equal(mockState.pinTargets[0]?.['version'], '1.2.3')
  assert.deepEqual(mockState.runCaptureCalls[0], {
    args: ['pack', '--config.ignore-scripts=true'],
    cmd: '/mock/pnpm',
    cwd: tempRoot,
    options: { env: { NPM_CONFIG_DRY_RUN: 'true' } },
  })

  // Fallback to root when tarball is absent from packDir
  resetMocks()
  const missingPackDir = path.join(tempRoot, 'empty-pack-dir')
  mkdirSync(missingPackDir, { recursive: true })
  const rootTarball = path.join(tempRoot, 'plain-2.0.0.tgz')
  writeFileSync(rootTarball, 'tgz')
  mockState.subject = {
    ...defaultSubject,
    name: 'plain',
    packDir: missingPackDir,
    version: '2.0.0',
  }
  const fromRoot = await defaultPackTarball('plain', '2.0.0', {
    root: tempRoot,
  })
  assert.equal(fromRoot, rootTarball)

  // Non-zero exit or missing tarball returns undefined
  resetMocks()
  mockState.runCaptureResult = { code: 1, stdout: '' }
  mockState.subject = { ...defaultSubject, name: 'plain', version: '2.0.0' }
  assert.equal(
    await defaultPackTarball('plain', '2.0.0', { root: tempRoot }),
    undefined,
  )

  resetMocks()
  assert.equal(
    await defaultPackTarball('@vowen/demo', '9.9.9', { root: tempRoot }),
    undefined,
  )
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as EnabledModule from '../../../../../.vowen/scripts/release/github/enabled.mts'

const ENABLED_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/release/github/enabled.mts',
    import.meta.url,
  ),
)
const ENABLED_URL = pathToFileURL(ENABLED_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.releaseGithubEnabledMocks')

interface EnabledMockState {
  isMainModule: boolean
  loadedConfig: { value: Record<string, unknown> } | undefined
  logs: string[]
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
}

const mockState: EnabledMockState = {
  isMainModule: true,
  loadedConfig: undefined,
  logs: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:enabled-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubEnabledMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:enabled-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubEnabledMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:enabled-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubEnabledMocks')]
          export const REPO_ROOT = '/mock/repo/root'
          export function loadVowenConfig() {
            return state.loadedConfig
          }
        `,
      }
    }
    if (url === 'mock:enabled-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubEnabledMocks')]
          export function getScriptLogger() {
            return {
              log(message) {
                state.logs.push(String(message))
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL
        ?.split('?')[0]
        ?.endsWith('/.vowen/scripts/release/github/enabled.mts')
    ) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:enabled-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:enabled-run-main' }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:enabled-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:enabled-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = (await import(ENABLED_URL)) as typeof EnabledModule
hooks.deregister()

test('enabled.mts re-exports config helpers and guards main() with isMainModule', () => {
  assert.equal(mod.githubReleaseEnabled(undefined), true)
  assert.equal(mod.githubReleaseEnabled({ release: { github: false } }), false)
  assert.equal(
    mod.githubReleaseAssetWorkflow({
      release: { githubAssetWorkflow: 'build.yml' },
    }),
    'build.yml',
  )
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(
    mockState.runMainCalls[0]?.meta.describe,
    'prints whether this repo cuts GitHub Releases',
  )
})

test('enabled.mts main logs true without GITHUB_OUTPUT when config is absent', t => {
  const prevOut = process.env['GITHUB_OUTPUT']
  delete process.env['GITHUB_OUTPUT']
  t.after(() => {
    if (prevOut === undefined) {
      delete process.env['GITHUB_OUTPUT']
    } else {
      process.env['GITHUB_OUTPUT'] = prevOut
    }
  })

  mockState.loadedConfig = undefined
  mockState.logs = []
  mockState.runMainCalls[0]?.fn()
  assert.deepEqual(mockState.logs, ['true'])
})

test('enabled.mts main writes enabled and asset_workflow to GITHUB_OUTPUT', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-enabled-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const outputPath = path.join(dir, 'github-output.txt')
  writeFileSync(outputPath, '', 'utf8')
  const prevOut = process.env['GITHUB_OUTPUT']
  process.env['GITHUB_OUTPUT'] = outputPath
  t.after(() => {
    if (prevOut === undefined) {
      delete process.env['GITHUB_OUTPUT']
    } else {
      process.env['GITHUB_OUTPUT'] = prevOut
    }
  })

  mockState.loadedConfig = {
    value: {
      release: { github: false, githubAssetWorkflow: 'assets.yml' },
    },
  }
  mockState.logs = []
  mockState.runMainCalls[0]?.fn()
  assert.deepEqual(mockState.logs, ['false'])
  assert.equal(
    readFileSync(outputPath, 'utf8'),
    'enabled=false\nasset_workflow=assets.yml\n',
  )

  writeFileSync(outputPath, '', 'utf8')
  mockState.loadedConfig = { value: {} }
  mockState.logs = []
  mockState.runMainCalls[0]?.fn()
  assert.deepEqual(mockState.logs, ['true'])
  assert.equal(
    readFileSync(outputPath, 'utf8'),
    'enabled=true\nasset_workflow=\n',
  )
})

test('enabled.mts CLI entrypoint executes via subprocess --import mock', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-enabled-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const outputPath = path.join(dir, 'github-output.txt')
  writeFileSync(outputPath, '', 'utf8')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const REPO_ROOT = '/tmp/mock-repo'
          export function loadVowenConfig() {
            return { value: { release: { github: false, githubAssetWorkflow: 'release.yaml' } } }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/release/github/enabled.mts') && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-paths' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const result = spawnSync(
    process.execPath,
    ['--import', preloadPath, ENABLED_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: outputPath },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'false')
  assert.equal(
    readFileSync(outputPath, 'utf8'),
    'enabled=false\nasset_workflow=release.yaml\n',
  )
})

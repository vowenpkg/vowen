import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { V8CoverageProvider } from '@vitest/coverage-v8/dist/provider.js'

import { createV8CoverageModule } from '../../../../.vowen/scripts/cover/v8-provider.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-v8-provider-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeMockProject(transformCalls: string[]) {
  return {
    config: {
      experimental: { viteModuleRunner: true },
      execArgv: [],
      env: {},
    },
    vite: {
      environments: {
        ssr: {
          transformRequest: async (url: string) => {
            transformCalls.push(url)
            return { code: `transformed:${url}`, map: null }
          },
        },
      },
    },
  } as unknown as Parameters<V8CoverageProvider['transformFile']>[1]
}

test('createV8CoverageModule preserves v8 exports and creates a V8CoverageProvider subclass', async () => {
  const mod = createV8CoverageModule({ untransformedFiles: [] })
  assert.equal(typeof mod.getProvider, 'function')
  assert.equal(typeof mod.takeCoverage, 'function')

  const provider = await mod.getProvider()
  assert.ok(provider instanceof V8CoverageProvider)
})

test('SourceBytesCoverageProvider forces transformed=false for untransformed file URLs and keeps transformed=true for others', async t => {
  const dir = makeTempDir(t)
  const untransformedPath = path.join(dir, 'untransformed.mjs')
  const transformedPath = path.join(dir, 'transformed.mjs')
  writeFileSync(untransformedPath, 'export const a = 1\n', 'utf8')
  writeFileSync(transformedPath, 'export const b = 2\n', 'utf8')

  const relativeUntransformed = path.relative(process.cwd(), untransformedPath)
  const mod = createV8CoverageModule({
    untransformedFiles: [relativeUntransformed],
  })
  const provider = await mod.getProvider()

  const transformCalls: string[] = []
  const project = makeMockProject(transformCalls)

  const untransformedResult = await provider.transformFile(
    pathToFileURL(untransformedPath).href,
    project,
    'ssr',
    true,
  )
  assert.deepEqual(untransformedResult, {
    code: 'export const a = 1\n',
    map: null,
  })
  assert.deepEqual(transformCalls, [])

  const transformedResult = await provider.transformFile(
    transformedPath,
    project,
    'ssr',
    true,
  )
  assert.deepEqual(transformedResult, {
    code: `transformed:${transformedPath}`,
    map: null,
  })
  assert.deepEqual(transformCalls, [transformedPath])
})

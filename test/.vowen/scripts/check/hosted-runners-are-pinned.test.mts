import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { RunnerImagePolicy } from '../../../../.vowen/scripts/github/runner-images.mts'

const REPO_ROOT_DEFAULT = fileURLToPath(new URL('../../../..', import.meta.url))
const TARGET_PATH = path.join(
  REPO_ROOT_DEFAULT,
  '.vowen/scripts/check/hosted-runners-are-pinned.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(
  path.join(REPO_ROOT_DEFAULT, '.vowen/scripts/paths.mts'),
).href

const MOCK_KEY = Symbol.for('vowen.test.hostedRunnersArePinnedMocks')
const mockState = {
  repoRoot: REPO_ROOT_DEFAULT,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hosted-runners-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PATHS_URL)}
          const key = Symbol.for('vowen.test.hostedRunnersArePinnedMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:hosted-runners-paths' }
    }
    return nextResolve(specifier, context)
  },
})

const { analyzeRunnerPins, findMovingRunnerLabels, main, scanRunnerPins } =
  await import('../../../../.vowen/scripts/check/hosted-runners-are-pinned.mts')

const stateWithSetters = mockState as typeof mockState & {
  setRepoRoot?: (value: string) => void
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-runners-unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createCliHarness(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-runners-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const hookPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    hookPath,
    `
import { registerHooks } from 'node:module'

const targetUrl = ${JSON.stringify(TARGET_URL)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-runners-paths' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-runners-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from ${JSON.stringify(PATHS_URL)}
          export const REPO_ROOT = process.env.TEST_REPO_ROOT
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  return {
    run(repoRoot: string, args: string[] = []) {
      return spawnSync(
        process.execPath,
        ['--import', hookPath, TARGET_PATH, ...args],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            TEST_REPO_ROOT: repoRoot,
          },
        },
      )
    },
  }
}

describe('hosted-runners-are-pinned', () => {
  it('detects moving runner labels in scalars, arrays, and expressions while allowing pinned and self-hosted runners', () => {
    assert.deepEqual(findMovingRunnerLabels(undefined), [])
    assert.deepEqual(findMovingRunnerLabels(42), [])
    assert.deepEqual(findMovingRunnerLabels({ labels: 'ubuntu-latest' }), [])
    assert.deepEqual(findMovingRunnerLabels('ubuntu-24.04'), [])
    assert.deepEqual(findMovingRunnerLabels('macos-26'), [])
    assert.deepEqual(findMovingRunnerLabels('windows-2025'), [])

    assert.deepEqual(findMovingRunnerLabels('ubuntu-latest'), ['ubuntu-latest'])
    assert.deepEqual(findMovingRunnerLabels('macos-latest-xlarge'), [
      'macos-latest-xlarge',
    ])
    assert.deepEqual(findMovingRunnerLabels('WINDOWS-LATEST'), [
      'WINDOWS-LATEST',
    ])

    assert.deepEqual(
      findMovingRunnerLabels(['self-hosted', 'ubuntu-latest']),
      [],
    )
    assert.deepEqual(findMovingRunnerLabels(['ubuntu-24.04', 'macos-latest']), [
      'macos-latest',
    ])

    assert.deepEqual(
      findMovingRunnerLabels(
        "${{ inputs.note == 'it''s' && 'ubuntu-latest' || 'macos-26' }}",
      ),
      ['ubuntu-latest'],
    )
  })

  it('analyzes runs-on, labels, matrix axes, matrix include, and managed runner policy', () => {
    assert.deepEqual(analyzeRunnerPins('null', '.github/workflows/ci.yml'), [])
    assert.deepEqual(analyzeRunnerPins('[]', '.github/workflows/empty.yml'), [])

    const workflowSource = [
      'jobs:',
      '  direct:',
      '    runs-on: ubuntu-latest',
      '  obj:',
      '    runs-on:',
      '      labels: [windows-latest]',
      '  matrixed:',
      '    runs-on: ${{ matrix.custom-host }}',
      '    strategy:',
      '      matrix:',
      '        os: [ubuntu-24.04]',
      '        custom-host: [macos-latest]',
      '        include:',
      '          - custom-host: windows-latest',
      '  pinned:',
      '    runs-on: ubuntu-24.04',
      '  no-runs-on:',
      '    steps: []',
    ].join('\n')

    const findings = analyzeRunnerPins(
      workflowSource,
      '.github\\workflows\\sample.yml',
    )
    assert.deepEqual(findings, [
      {
        file: '.github/workflows/sample.yml',
        label: 'ubuntu-latest',
        location: 'jobs.direct.runs-on',
      },
      {
        file: '.github/workflows/sample.yml',
        label: 'windows-latest',
        location: 'jobs.obj.runs-on.labels',
      },
      {
        file: '.github/workflows/sample.yml',
        label: 'macos-latest',
        location: 'jobs.matrixed.strategy.matrix.custom-host',
      },
      {
        file: '.github/workflows/sample.yml',
        label: 'windows-latest',
        location: 'jobs.matrixed.strategy.matrix.include[0].custom-host',
      },
    ])

    const customPolicy: RunnerImagePolicy = {
      schemaVersion: 1,
      roles: {
        'linux-x64': {
          os: 'ubuntu',
          architecture: 'x64',
          variant: '',
          label: 'ubuntu-26.04',
          channel: 'ubuntu26',
          release: 'ubuntu26/1',
          publishedAt: '2026-01-01T00:00:00Z',
          aliases: ['ubuntu-latest'],
          previousLabels: ['ubuntu-24.04'],
        },
      },
      locations: [
        {
          file: '.github/workflows/ci-gates.yml',
          path: ['jobs', 'check', 'runs-on'],
          role: 'linux-x64',
        },
      ],
    }

    const policyFindings = analyzeRunnerPins(
      'jobs:\n  check:\n    runs-on: ubuntu-24.04\n',
      'template/base/universal/.github/workflows/ci-gates.yml',
      { policy: customPolicy },
    )
    assert.deepEqual(policyFindings, [
      {
        file: 'template/base/universal/.github/workflows/ci-gates.yml',
        label:
          '.github/workflows/ci-gates.yml: managed linux-x64 baseline must use ubuntu-26.04',
        location: 'managed runner policy',
      },
    ])
  })

  it('scans workflow directories across live and template roots and ignores non-YAML entries', t => {
    const root = makeTempRepo(t)
    const liveDir = path.join(root, '.github', 'workflows')
    const templateDir = path.join(
      root,
      'template',
      'base',
      'universal',
      '.github',
      'workflows',
    )
    mkdirSync(path.join(liveDir, 'nested-dir'), { recursive: true })
    mkdirSync(templateDir, { recursive: true })

    writeFileSync(path.join(liveDir, 'README.md'), 'not yaml\n', 'utf8')
    writeFileSync(
      path.join(liveDir, 'ok.yaml'),
      'jobs:\n  build:\n    runs-on: ubuntu-24.04\n',
      'utf8',
    )
    writeFileSync(
      path.join(templateDir, 'bad.yml'),
      'jobs:\n  lint:\n    runs-on: macos-latest\n',
      'utf8',
    )

    const findings = scanRunnerPins(root)
    assert.deepEqual(findings, [
      {
        file: 'template/base/universal/.github/workflows/bad.yml',
        label: 'macos-latest',
        location: 'jobs.lint.runs-on',
      },
    ])
  })

  it('runs main() in-process for clean and failing repos', t => {
    const root = makeTempRepo(t)
    const wfDir = path.join(root, '.github', 'workflows')
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      path.join(wfDir, 'ci.yml'),
      'jobs:\n  test:\n    runs-on: ubuntu-24.04\n',
      'utf8',
    )

    stateWithSetters.setRepoRoot?.(root)
    t.after(() => {
      stateWithSetters.setRepoRoot?.(REPO_ROOT_DEFAULT)
    })

    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    assert.equal(main(), 0)
    assert.equal(stderrChunks.length, 0)

    writeFileSync(
      path.join(wfDir, 'bad.yml'),
      'jobs:\n  test:\n    runs-on: ubuntu-latest\n',
      'utf8',
    )
    assert.equal(main(), 1)
    assert.match(
      stderrChunks.join(''),
      /Moving hosted runner at \.github\/workflows\/bad\.yml: jobs\.test\.runs-on\. Saw ubuntu-latest/,
    )
  })

  it('executes the CLI entrypoint via isMainModule', t => {
    const harness = createCliHarness(t)
    const root = makeTempRepo(t)
    const wfDir = path.join(root, '.github', 'workflows')
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      path.join(wfDir, 'ci.yml'),
      'jobs:\n  test:\n    runs-on: ubuntu-24.04\n',
      'utf8',
    )

    const passRes = harness.run(root)
    assert.equal(passRes.status, 0, passRes.stderr)

    writeFileSync(
      path.join(wfDir, 'ci.yml'),
      'jobs:\n  test:\n    runs-on: windows-latest\n',
      'utf8',
    )
    const failRes = harness.run(root)
    assert.equal(failRes.status, 1)
    assert.match(failRes.stderr, /windows-latest/)
  })
})

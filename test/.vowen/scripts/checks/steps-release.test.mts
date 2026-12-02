import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildReleaseAndDocsSteps } from '../../../../.vowen/scripts/checks/steps-release.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const STEPS_RELEASE_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/checks/steps-release.mts'),
).href

interface LoggedEvent {
  cmd?: string
  cmdArgs?: string[]
  kind: 'advisoryStep' | 'declaredDocumentationChecks' | 'releaseStep' | 'run'
  repoRoot?: string
}

function createHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-steps-release-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const runnerPath = path.join(dir, 'runner.mjs')
  const logPath = path.join(dir, 'events.jsonl')
  const resultsPath = path.join(dir, 'results.json')
  const fakeRepoWithoutBootstrap = path.join(dir, 'repo-no-bootstrap')
  const fakeRepoWithBootstrap = path.join(dir, 'repo-with-bootstrap')

  mkdirSync(fakeRepoWithoutBootstrap, { recursive: true })
  mkdirSync(path.join(fakeRepoWithBootstrap, 'scripts', 'repo', 'gen'), {
    recursive: true,
  })
  writeFileSync(
    path.join(fakeRepoWithBootstrap, 'scripts', 'repo', 'gen', 'bootstrap.mts'),
    '// stub bootstrap generator\n',
  )

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/checks/steps.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function log(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          function labelFor(cmd, cmdArgs) {
            const script = cmdArgs.find(a => a.endsWith('.mts')) ?? cmdArgs[0]
            return script ? script.slice(script.lastIndexOf('/') + 1) : cmd
          }
          export async function run(cmd, cmdArgs) {
            log({ kind: 'run', cmd, cmdArgs })
            return {
              label: labelFor(cmd, cmdArgs),
              ms: 1,
              ok: true,
              output: 'ok:' + cmd + ':' + cmdArgs.join(' '),
            }
          }
          export function advisoryStep(cmdArgs) {
            return Object.assign(
              async () => {
                log({ kind: 'advisoryStep', cmdArgs })
                return {
                  label: labelFor('node', cmdArgs),
                  ms: 1,
                  ok: true,
                  output: 'adv:' + cmdArgs.join(' '),
                }
              },
              { advisory: true },
            )
          }
          export function releaseStep(cmdArgs) {
            return async () => {
              log({ kind: 'releaseStep', cmdArgs })
              return {
                label: labelFor('node', cmdArgs),
                ms: 1,
                ok: true,
                output: 'rel:' + cmdArgs.join(' '),
              }
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/check/docs-file-references-resolve.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function declaredDocumentationChecks(repoRoot) {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({ kind: 'declaredDocumentationChecks', repoRoot }) + '\\\\n',
            )
            return JSON.parse(process.env.TEST_DOC_CHECKS ?? '[]')
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/paths.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const REPO_ROOT = process.env.TEST_REPO_ROOT
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/env/rewire.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function getEnvValue(key) {
            return process.env[key]
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  writeFileSync(
    runnerPath,
    `import { writeFileSync } from 'node:fs'
const { buildReleaseAndDocsSteps } = await import(${JSON.stringify(STEPS_RELEASE_URL)})
const steps = buildReleaseAndDocsSteps()
const results = []
for (let i = 0; i < steps.length; i += 1) {
  const step = steps[i]
  const res = await step()
  results.push({
    advisory: Boolean(step.advisory),
    nullProto: Object.getPrototypeOf(res) === null,
    res,
  })
}
writeFileSync(process.env.TEST_RESULTS_PATH, JSON.stringify(results))
`,
  )

  const runScenario = (options: {
    ci?: string | undefined
    docChecks?: string[] | undefined
    release?: string | undefined
    repoRoot: string
  }) => {
    writeFileSync(logPath, '')
    const baseEnv = { ...process.env }
    delete baseEnv['NODE_COMPILE_CACHE']
    delete baseEnv['CI']
    delete baseEnv['VOWEN_CHECK_RELEASE']
    if (options.ci !== undefined) {
      baseEnv['CI'] = options.ci
    }
    if (options.release !== undefined) {
      baseEnv['VOWEN_CHECK_RELEASE'] = options.release
    }

    const res = spawnSync(
      process.execPath,
      ['--import', hookPath, runnerPath],
      {
        encoding: 'utf8',
        env: {
          ...baseEnv,
          TEST_DOC_CHECKS: JSON.stringify(options.docChecks ?? []),
          TEST_LOG_PATH: logPath,
          TEST_REPO_ROOT: options.repoRoot,
          TEST_RESULTS_PATH: resultsPath,
        },
      },
    )
    assert.equal(res.status, 0, res.stderr || res.stdout)
    const events = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as LoggedEvent)
    const results = JSON.parse(readFileSync(resultsPath, 'utf8')) as Array<{
      advisory: boolean
      nullProto: boolean
      res: {
        label: string
        ms: number
        ok: boolean
        output: string
        skipped?: boolean
      }
    }>
    return { events, results }
  }

  return {
    fakeRepoWithBootstrap,
    fakeRepoWithoutBootstrap,
    runScenario,
  }
}

test('buildReleaseAndDocsSteps returns callable CheckSteps without invoking them', () => {
  const steps = buildReleaseAndDocsSteps()
  assert.equal(Array.isArray(steps), true)
  assert.equal(steps.length >= 60, true)
  const advisoryCount = steps.filter(s => s.advisory).length
  assert.equal(advisoryCount >= 7, true)
  for (const step of steps) {
    assert.equal(typeof step, 'function')
  }
})

test('executes all release/docs steps off CI and without release flag', t => {
  const { fakeRepoWithoutBootstrap, runScenario } = createHarness(t)
  const { events, results } = runScenario({
    repoRoot: fakeRepoWithoutBootstrap,
  })

  const docEvent = events.find(e => e.kind === 'declaredDocumentationChecks')
  assert.equal(docEvent?.repoRoot, fakeRepoWithoutBootstrap)

  const releaseCalls = events
    .filter(e => e.kind === 'releaseStep')
    .map(e => e.cmdArgs?.[0])
  assert.equal(
    releaseCalls.includes('.vowen/scripts/check/bundle-is-installable.mts'),
    true,
  )

  const bootstrapResult = results.find(
    entry => entry.res.label === 'gen/bootstrap.mts',
  )
  assert.deepEqual(bootstrapResult?.res, {
    label: 'gen/bootstrap.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: true,
  })

  const runCalls = events.filter(e => e.kind === 'run').map(e => e.cmdArgs?.[0])
  assert.equal(
    runCalls.includes('.vowen/scripts/check/hosted-runners-are-pinned.mts'),
    true,
  )
  assert.equal(
    runCalls.includes('.vowen/scripts/check/bot-signing-email-matches-key.mts'),
    true,
  )
  assert.equal(runCalls.includes('scripts/repo/gen/bootstrap.mts'), false)
})

test('executes CI bundle skip, bootstrap --check when present, and declared documentation steps', t => {
  const { fakeRepoWithBootstrap, runScenario } = createHarness(t)
  const { events, results } = runScenario({
    ci: '1',
    docChecks: ['docs:api', 'docs:cli'],
    release: '1',
    repoRoot: fakeRepoWithBootstrap,
  })

  const bundleResult = results.find(
    entry => entry.res.label === 'bundle-is-installable.mts',
  )
  assert.deepEqual(bundleResult?.res, {
    label: 'bundle-is-installable.mts',
    ms: 0,
    ok: true,
    output:
      'Bundle round-trip runs after artifact downloads in publish-vowen-pack.yml.\n',
    skipped: true,
  })

  const bootstrapRun = events.find(
    e =>
      e.kind === 'run' &&
      e.cmd === 'node' &&
      e.cmdArgs?.[0] === 'scripts/repo/gen/bootstrap.mts',
  )
  assert.deepEqual(bootstrapRun?.cmdArgs, [
    'scripts/repo/gen/bootstrap.mts',
    '--check',
  ])

  const docResults = results.filter(entry =>
    entry.res.label.startsWith('documentation:'),
  )
  assert.equal(docResults.length, 2)
  assert.equal(docResults[0]?.advisory, true)
  assert.equal(docResults[0]?.nullProto, true)
  assert.equal(docResults[0]?.res.label, 'documentation:docs:api')
  assert.equal(docResults[0]?.res.output, 'ok:pnpm:run docs:api')
  assert.equal(docResults[1]?.advisory, true)
  assert.equal(docResults[1]?.nullProto, true)
  assert.equal(docResults[1]?.res.label, 'documentation:docs:cli')
  assert.equal(docResults[1]?.res.output, 'ok:pnpm:run docs:cli')
})

test('handles VOWEN_CHECK_RELEASE=1 when scripts/repo/gen/bootstrap.mts is absent', t => {
  const { fakeRepoWithoutBootstrap, runScenario } = createHarness(t)
  const { events, results } = runScenario({
    release: '1',
    repoRoot: fakeRepoWithoutBootstrap,
  })

  const bootstrapResult = results.find(
    entry => entry.res.label === 'gen/bootstrap.mts',
  )
  assert.deepEqual(bootstrapResult?.res, {
    label: 'gen/bootstrap.mts',
    ms: 0,
    ok: true,
    output: '',
    skipped: false,
  })

  const bootstrapRun = events.find(
    e =>
      e.kind === 'run' && e.cmdArgs?.[0] === 'scripts/repo/gen/bootstrap.mts',
  )
  assert.equal(bootstrapRun, undefined)
})

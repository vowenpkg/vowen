import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const CLI_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/workflow/actions-lock/ci/remote.mts',
)
const CLI_URL = pathToFileURL(CLI_PATH).href

test('importing ci/remote.mts does not execute runMain()', async () => {
  const mod = await import(CLI_URL)
  assert.deepEqual(Object.keys(mod), [])
})

test('ci/remote.mts handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'actions-lock-ci-remote-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'remote.mts')
  assert.equal(manifest.description, 'verifies actions.lock against GitHub')

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: pnpm run workflow:actions:lock:ci:remote/,
  )

  const verificationMockPath = path.join(dir, 'verification-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    verificationMockPath,
    `export async function verifyActionsLockCommand(mode) {
  process.stdout.write(JSON.stringify({ mode }) + '\\n')
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const mockUrl = ${JSON.stringify(pathToFileURL(verificationMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && specifier === '../verification.mts') {
      return { shortCircuit: true, url: mockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(process.execPath, ['--import', preloadPath, CLI_PATH], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout), { mode: 'ci:remote' })
})

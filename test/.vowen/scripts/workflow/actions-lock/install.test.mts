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
  '.vowen/scripts/workflow/actions-lock/install.mts',
)
const CLI_URL = pathToFileURL(CLI_PATH).href

test('importing install.mts does not execute runMain()', async () => {
  const mod = await import(CLI_URL)
  assert.deepEqual(Object.keys(mod), [])
})

test('install.mts handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'actions-lock-install-'))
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
  assert.equal(manifest.name, 'install.mts')
  assert.equal(
    manifest.description,
    'run the pinned GitHub Actions lock install operation',
  )

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run workflow:actions:lock:install/)

  const actionsLockMockPath = path.join(dir, 'actions-lock-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    actionsLockMockPath,
    `export async function runActionsLockCommand(mode) {
  process.stdout.write(JSON.stringify({ mode }) + '\\n')
  return { data: undefined, exitCode: 0 }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const mockUrl = ${JSON.stringify(pathToFileURL(actionsLockMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && specifier === './actions-lock.mts') {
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
  assert.deepEqual(JSON.parse(run.stdout), { mode: 'install' })
})

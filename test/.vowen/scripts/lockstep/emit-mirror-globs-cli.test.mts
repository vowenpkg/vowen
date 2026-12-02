import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(SCRIPTS_DIR, 'lockstep/emit-mirror-globs-cli.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href
const IMPL_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'lockstep/emit-mirror-globs.mts'),
).href

test('importing emit-mirror-globs-cli.mts does not execute main()', async () => {
  const mod = await import(CLI_URL)
  assert.deepEqual(Object.keys(mod), [])
})

test('emit-mirror-globs-cli.mts handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'lockstep-emit-mirror-globs-cli-shim-'),
  )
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
  assert.equal(manifest.name, 'emit-mirror-globs-cli.mts')
  assert.match(manifest.description, /lockstep-mirrors/)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run lockstep:emit-mirror-globs/)

  const implMockPath = path.join(dir, 'impl-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    implMockPath,
    `export const SCRIPT_META = {
  describe: 'mock emit-mirror-globs',
  help: 'Usage: mock',
  json: 'result',
}
export function main() {
  process.stdout.write('mock-emit-mirror-globs-ran\\n')
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const implMockUrl = ${JSON.stringify(pathToFileURL(implMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && specifier === './emit-mirror-globs.mts') {
      return { shortCircuit: true, url: implMockUrl }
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
  assert.equal(run.stdout.trim(), 'mock-emit-mirror-globs-ran')
  assert.ok(IMPL_URL.endsWith('/emit-mirror-globs.mts'))
})

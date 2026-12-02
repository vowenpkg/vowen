import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(SCRIPTS_DIR, 'notion/planning/update.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href

test('importing notion/planning/update.mts does not execute main()', async () => {
  const mod = await import(CLI_URL)
  assert.deepEqual(Object.keys(mod), [])
})

test('notion/planning/update.mts handles --describe, --help, and runMain delegation', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'notion-planning-update-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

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
  assert.equal(manifest.name, 'update.mts')
  assert.match(manifest.description, /planning status update for Notion/)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run notion:planning:update/)

  const implMockPath = path.join(dir, 'status-update-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    implMockPath,
    `export function main(argv, layout) {
  return { exitCode: 0, data: { argv, layout } }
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
    if (context.parentURL === cliUrl && specifier === '../status/update.mts') {
      return { shortCircuit: true, url: implMockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      CLI_PATH,
      '--input',
      'in.json',
      '--format',
      'notion',
      '--json',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(run.stdout) as {
    ok: boolean
    exitCode: number
    data: { argv: string[]; layout: string }
  }
  assert.deepEqual(result, {
    ok: true,
    exitCode: 0,
    data: {
      argv: ['--input', 'in.json', '--format', 'notion'],
      layout: 'planning',
    },
  })
})

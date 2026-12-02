import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface OutputState {
  errors: string[]
  scriptArgs: string[]
  stdoutChunks: string[]
}

const OUTPUT_SYMBOL = Symbol.for('vowen.test.externalToolsShow.output')
const REPO_ROOT_SYMBOL = Symbol.for('vowen.test.externalToolsShow.repoRoot')
const globals = globalThis as Record<symbol, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-external-tools-show-root-'),
)
globals[REPO_ROOT_SYMBOL] = tempRepoRoot

const outputState: OutputState = {
  errors: [],
  scriptArgs: [],
  stdoutChunks: [],
}
globals[OUTPUT_SYMBOL] = outputState

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsShow.output')
export function getScriptArgs() {
  return [...globalThis[sym].scriptArgs]
}
export function getScriptLogger() {
  return {
    info(m) { globalThis[sym].stdoutChunks.push(String(m) + '\\n') },
    log(m) { globalThis[sym].stdoutChunks.push(String(m) + '\\n') },
    warn(m) { globalThis[sym].errors.push(String(m)) },
    error(m) { globalThis[sym].errors.push(String(m)) },
    fail(m) { globalThis[sym].errors.push(String(m)) },
  }
}
export function writeScriptStdout(chunk) {
  globalThis[sym].stdoutChunks.push(String(chunk))
  return true
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsShow.repoRoot')
export const REPO_ROOT = globalThis[sym]
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/external-tools/show.mts') &&
      specifier === '../process/script-output.mts'
    ) {
      return { shortCircuit: true, url: scriptOutputMockUrl }
    }
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/_shared.mts',
      ) &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: pathsMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[OUTPUT_SYMBOL]
  delete globals[REPO_ROOT_SYMBOL]
})

const { main, parseArgs } =
  await import('../../../../.vowen/scripts/external-tools/show.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/show.mts',
    import.meta.url,
  ),
)

function resetOutput(scriptArgs: string[] = []): void {
  outputState.errors = []
  outputState.stdoutChunks = []
  outputState.scriptArgs = scriptArgs
}

function stdoutText(): string {
  return outputState.stdoutChunks.join('')
}

test('parseArgs parses positional name, --target, and default script args', () => {
  resetOutput(['shellcheck', '--target', 'custom.json'])
  assert.deepEqual(parseArgs(), {
    name: 'shellcheck',
    target: 'custom.json',
  })

  assert.deepEqual(parseArgs(['jq']), {
    name: 'jq',
    target: undefined,
  })
  assert.deepEqual(parseArgs([]), {
    name: undefined,
    target: undefined,
  })
})

test('parseArgs rejects unknown flags, missing --target value, and extra positionals', () => {
  assert.throws(() => parseArgs(['--bogus']), /Unknown argument: --bogus/)
  assert.throws(
    () => parseArgs(['jq', '--target']),
    /--target requires a value/,
  )
  assert.throws(
    () => parseArgs(['jq', 'extra']),
    /Unexpected positional argument: extra/,
  )
})

test('main returns exit code 1 when tool name is omitted', async () => {
  resetOutput([])
  const code = await main()
  assert.equal(code, 1)
  assert.deepEqual(outputState.errors, [
    'show requires a tool name: show <name> [--target <file>]',
  ])
})

test('main skips invalid/missing manifests and returns 1 when tool is not found', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-show-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  const setupDir = path.join(tempRepoRoot, '.vowen/scripts/setup')
  mkdirSync(repoConfigDir, { recursive: true })
  mkdirSync(setupDir, { recursive: true })
  t.after(() => {
    rmSync(configDir, { recursive: true, force: true })
    rmSync(path.join(tempRepoRoot, '.vowen'), { recursive: true, force: true })
  })

  writeFileSync(path.join(configDir, 'external-tools.json'), '{not-json')
  writeFileSync(path.join(repoConfigDir, 'external-tools.json'), '{}\n')
  writeFileSync(
    path.join(setupDir, 'external-tools.json'),
    JSON.stringify({ tools: { other: { version: '1.0.0' } } }),
  )

  resetOutput()
  const code = await main(['nonexistent'])
  assert.equal(code, 1)
  assert.equal(stdoutText(), '')
  assert.deepEqual(outputState.errors, [
    'Tool "nonexistent" not found in any target manifest.',
  ])

  const missingTarget = path.join(dir, 'does-not-exist.json')
  resetOutput()
  const missingCode = await main(['ripgrep', '--target', missingTarget])
  assert.equal(missingCode, 1)
  assert.deepEqual(outputState.errors, [
    'Tool "ripgrep" not found in any target manifest.',
  ])
})

test('main prints matching entries from all manifests or a single --target', async t => {
  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  mkdirSync(repoConfigDir, { recursive: true })
  t.after(() => {
    rmSync(configDir, { recursive: true, force: true })
  })

  const manifest1 = path.join(configDir, 'external-tools.json')
  const manifest2 = path.join(repoConfigDir, 'external-tools.json')
  const entry1 = { version: '14.0.0', repository: 'github:BurntSushi/ripgrep' }
  const entry2 = { version: '14.1.0', repository: 'github:BurntSushi/ripgrep' }

  writeFileSync(
    manifest1,
    JSON.stringify({ tools: { ripgrep: entry1, fd: { version: '10.0.0' } } }),
  )
  writeFileSync(manifest2, JSON.stringify({ tools: { ripgrep: entry2 } }))

  resetOutput()
  const sweepCode = await main(['ripgrep'])
  assert.equal(sweepCode, 0)
  assert.equal(outputState.errors.length, 0)
  const sweepOut = stdoutText()
  assert.match(sweepOut, /# \.config\/external-tools\.json\n/)
  assert.match(sweepOut, /"version": "14\.0\.0"/)
  assert.match(sweepOut, /# \.config\/repo\/external-tools\.json\n/)
  assert.match(sweepOut, /"version": "14\.1\.0"/)

  resetOutput(['fd', '--target', manifest1])
  const targetCode = await main()
  assert.equal(targetCode, 0)
  assert.equal(
    stdoutText(),
    `# .config/external-tools.json\n${JSON.stringify({ version: '10.0.0' }, null, 2)}\n`,
  )
})

test('show CLI entrypoint serves --describe, --help, and runs against a temp manifest', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-show-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRes = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /print one external tool's full entry/)

  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/external-tools\/show\.mts/,
  )

  const target = path.join(dir, 'tools.json')
  writeFileSync(
    target,
    JSON.stringify({ tools: { ripgrep: { version: '14.0.0' } } }, null, 2),
  )

  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/external-tools/_shared.mts') && specifier === '../paths.mts') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent('export const REPO_ROOT = ${JSON.stringify(dir)}'),
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const runRes = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preload).href,
      SCRIPT_PATH,
      'ripgrep',
      '--target',
      target,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0, runRes.stderr)
  assert.match(runRes.stdout, /# tools\.json/)
  assert.match(runRes.stdout, /"version": "14\.0\.0"/)
})

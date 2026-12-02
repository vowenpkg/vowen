import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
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

const OUTPUT_SYMBOL = Symbol.for('vowen.test.externalToolsDelete.output')
const REPO_ROOT_SYMBOL = Symbol.for('vowen.test.externalToolsDelete.repoRoot')
const globals = globalThis as Record<symbol, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-external-tools-delete-root-'),
)
globals[REPO_ROOT_SYMBOL] = tempRepoRoot

const outputState: OutputState = {
  errors: [],
  scriptArgs: [],
  stdoutChunks: [],
}
globals[OUTPUT_SYMBOL] = outputState

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsDelete.output')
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
const sym = Symbol.for('vowen.test.externalToolsDelete.repoRoot')
export const REPO_ROOT = globalThis[sym]
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/delete.mts',
      ) &&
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
  await import('../../../../.vowen/scripts/external-tools/delete.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/delete.mts',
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

test('parseArgs parses positional name, --target, --apply, and default script args', () => {
  resetOutput(['shellcheck', '--target', 'custom.json', '--apply'])
  assert.deepEqual(parseArgs(), {
    apply: true,
    name: 'shellcheck',
    target: 'custom.json',
  })

  assert.deepEqual(parseArgs(['jq']), {
    apply: false,
    name: 'jq',
    target: undefined,
  })
  assert.deepEqual(parseArgs([]), {
    apply: false,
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
    'delete requires a tool name: delete <name> [--apply]',
  ])
})

test('main handles unreadable/invalid manifests fail-soft and returns 1 when tool is absent', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-delete-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Populate tempRepoRoot with one invalid JSON manifest and one manifest without `tools`
  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  mkdirSync(repoConfigDir, { recursive: true })
  writeFileSync(path.join(configDir, 'external-tools.json'), '{not-json')
  writeFileSync(path.join(repoConfigDir, 'external-tools.json'), '{}\n')

  t.after(() => {
    rmSync(configDir, { recursive: true, force: true })
  })

  resetOutput()
  const code = await main(['nonexistent'])
  assert.equal(code, 1)
  assert.deepEqual(outputState.errors, [
    'Tool "nonexistent" not found in any target manifest.',
  ])

  const singleTarget = path.join(dir, 'empty.json')
  writeFileSync(
    singleTarget,
    JSON.stringify({ tools: { other: { version: '1.0.0' } } }),
  )
  resetOutput()
  const singleCode = await main(['nonexistent', '--target', singleTarget])
  assert.equal(singleCode, 1)
})

test('main dry-run prints diff across matching manifests without mutating files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-delete-dry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const manifestA = path.join(dir, 'a.json')
  const originalA = `${JSON.stringify(
    {
      tools: {
        keepMe: { version: '1.0.0' },
        dropMe: { repository: 'github:org/drop', version: '2.0.0' },
      },
    },
    null,
    2,
  )}\n`
  writeFileSync(manifestA, originalA)

  resetOutput()
  const code = await main(['dropMe', '--target', manifestA])
  assert.equal(code, 0)
  assert.equal(outputState.errors.length, 0)
  const out = stdoutText()
  assert.match(out, /would remove "dropMe"/)
  assert.match(out, /- {/)
  assert.match(out, /-   "version": "2\.0\.0"/)
  assert.match(out, /Dry run\. Pass --apply to write\./)
  assert.equal(readFileSync(manifestA, 'utf8'), originalA)
})

test('main --apply removes tool from all matching manifests and preserves surviving keys', async t => {
  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  mkdirSync(repoConfigDir, { recursive: true })
  t.after(() => {
    rmSync(configDir, { recursive: true, force: true })
  })

  const manifest1 = path.join(configDir, 'external-tools.json')
  const manifest2 = path.join(repoConfigDir, 'external-tools.json')
  writeFileSync(
    manifest1,
    `${JSON.stringify(
      {
        tools: {
          zeta: { version: '1.0.0' },
          alpha: { version: '2.0.0' },
        },
      },
      null,
      2,
    )}\n`,
  )
  writeFileSync(
    manifest2,
    `${JSON.stringify(
      {
        tools: {
          alpha: { version: '2.0.0' },
        },
      },
      null,
      2,
    )}\n`,
  )

  resetOutput()
  const code = await main(['alpha', '--apply'])
  assert.equal(code, 0)

  const out = stdoutText()
  assert.match(out, /--- \.config\/external-tools\.json \(remove "alpha"\)/)
  assert.match(
    out,
    /--- \.config\/repo\/external-tools\.json \(remove "alpha"\)/,
  )
  assert.match(out, /Removed "alpha" from \.config\/external-tools\.json/)
  assert.match(out, /Removed "alpha" from \.config\/repo\/external-tools\.json/)

  const parsed1 = JSON.parse(readFileSync(manifest1, 'utf8')) as {
    tools: Record<string, unknown>
  }
  assert.deepEqual(parsed1.tools, { zeta: { version: '1.0.0' } })

  const parsed2 = JSON.parse(readFileSync(manifest2, 'utf8')) as {
    tools: Record<string, unknown>
  }
  assert.deepEqual(parsed2.tools, {})
})

test('delete CLI entrypoint serves --help and executes --apply against a temp manifest', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-delete-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/external-tools\/delete\.mts/,
  )

  const target = path.join(dir, 'tools.json')
  writeFileSync(
    target,
    `${JSON.stringify({ tools: { ripgrep: { version: '14.0.0' }, fd: { version: '10.0.0' } } }, null, 2)}\n`,
  )

  // Verify real subprocess invocation with --import registerHooks works end-to-end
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

  const applyRes = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preload).href,
      SCRIPT_PATH,
      'ripgrep',
      '--target',
      target,
      '--apply',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(applyRes.status, 0, applyRes.stderr)
  assert.match(applyRes.stdout, /Removed "ripgrep"/)
  const parsed = JSON.parse(readFileSync(target, 'utf8')) as {
    tools: Record<string, unknown>
  }
  assert.deepEqual(parsed.tools, { fd: { version: '10.0.0' } })
})

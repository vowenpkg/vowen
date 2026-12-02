import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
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
  scriptArgs: string[]
  stdoutChunks: string[]
}

const OUTPUT_SYMBOL = Symbol.for('vowen.test.externalToolsSort.output')
const REPO_ROOT_SYMBOL = Symbol.for('vowen.test.externalToolsSort.repoRoot')
const globals = globalThis as Record<symbol, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-external-tools-sort-root-'),
)
globals[REPO_ROOT_SYMBOL] = tempRepoRoot

const outputState: OutputState = {
  scriptArgs: [],
  stdoutChunks: [],
}
globals[OUTPUT_SYMBOL] = outputState

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsSort.output')
export function getScriptArgs() {
  return [...globalThis[sym].scriptArgs]
}
export function writeScriptStdout(chunk) {
  globalThis[sym].stdoutChunks.push(String(chunk))
  return true
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsSort.repoRoot')
export const REPO_ROOT = globalThis[sym]
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/external-tools/sort.mts') &&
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

const { isSorted, main, parseArgs, sortTools } =
  await import('../../../../.vowen/scripts/external-tools/sort.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/sort.mts',
    import.meta.url,
  ),
)

function resetOutput(scriptArgs: string[] = []): void {
  outputState.stdoutChunks = []
  outputState.scriptArgs = scriptArgs
}

function stdoutText(): string {
  return outputState.stdoutChunks.join('')
}

test('parseArgs parses defaults, --apply, --target, and rejects invalid arguments', () => {
  resetOutput(['--target', 'custom.json', '--apply'])
  assert.deepEqual(parseArgs(), {
    target: 'custom.json',
    apply: true,
  })

  resetOutput([])
  assert.deepEqual(parseArgs({}), {
    target: undefined,
    apply: false,
  })

  assert.deepEqual(parseArgs({ argv: ['--target', 'manifest.json'] }), {
    target: 'manifest.json',
    apply: false,
  })

  assert.throws(
    () => parseArgs({ argv: ['--target'] }),
    /--target requires a value/,
  )
  assert.throws(
    () => parseArgs({ argv: ['--bogus'] }),
    /Unknown argument: --bogus/,
  )
  assert.throws(
    () => parseArgs({ argv: ['extra'] }),
    /Unexpected positional argument: extra/,
  )
})

test('sortTools and isSorted check and rebuild key order without altering values', () => {
  assert.equal(isSorted({}), true)
  assert.equal(isSorted({ alpha: { version: '1.0.0' } }), true)
  assert.equal(
    isSorted({ alpha: { version: '1' }, beta: { version: '2' } }),
    true,
  )
  assert.equal(
    isSorted({ beta: { version: '2' }, alpha: { version: '1' } }),
    false,
  )

  const zeta = { version: '3.0.0' }
  const alpha = { version: '1.0.0' }
  const beta = { version: '2.0.0' }
  const rebuilt = sortTools({ zeta, alpha, beta })
  assert.deepEqual(Object.keys(rebuilt), ['alpha', 'beta', 'zeta'])
  assert.equal(rebuilt['alpha'], alpha)
  assert.equal(rebuilt['beta'], beta)
  assert.equal(rebuilt['zeta'], zeta)
  assert.deepEqual(sortTools({}), {})
})

test('main handles already-sorted, invalid, and missing-tools manifests', async t => {
  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  const setupDir = path.join(tempRepoRoot, '.vowen/scripts/setup')
  mkdirSync(repoConfigDir, { recursive: true })
  mkdirSync(setupDir, { recursive: true })
  t.after(() => {
    rmSync(configDir, { recursive: true, force: true })
    rmSync(path.join(tempRepoRoot, '.vowen'), { recursive: true, force: true })
  })

  writeFileSync(path.join(configDir, 'external-tools.json'), '{bad-json')
  writeFileSync(path.join(repoConfigDir, 'external-tools.json'), '{}\n')
  writeFileSync(
    path.join(setupDir, 'external-tools.json'),
    JSON.stringify({
      tools: { alpha: { version: '1.0.0' }, beta: { version: '2.0.0' } },
    }),
  )

  resetOutput([])
  const code = await main()
  assert.equal(code, 0)
  assert.equal(stdoutText(), 'All manifests already sorted.\n')
})

test('main dry-run reports reordering without mutating files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sort-dry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const target = path.join(dir, 'tools.json')
  const original = `${JSON.stringify(
    {
      tools: {
        zeta: { version: '2.0.0' },
        alpha: { version: '1.0.0' },
      },
    },
    null,
    2,
  )}\n`
  writeFileSync(target, original)

  resetOutput()
  const code = await main({ argv: ['--target', target] })
  assert.equal(code, 0)
  const out = stdoutText()
  assert.match(out, /\(would sort\)/)
  assert.match(out, /before: zeta, alpha/)
  assert.match(out, /after:\s+alpha, zeta/)
  assert.match(out, /Dry run\. Pass --apply to write\./)
  assert.equal(readFileSync(target, 'utf8'), original)
})

test('main --apply rewrites unsorted manifests and skips read-only mirrors in sweep mode', async t => {
  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  mkdirSync(repoConfigDir, { recursive: true })

  const writableManifest = path.join(repoConfigDir, 'external-tools.json')
  const readOnlyMirror = path.join(configDir, 'external-tools.json')

  t.after(() => {
    chmodSync(readOnlyMirror, 0o644)
    rmSync(configDir, { recursive: true, force: true })
  })

  writeFileSync(
    readOnlyMirror,
    `${JSON.stringify(
      {
        tools: {
          zeta: { version: '2.0.0' },
          alpha: { version: '1.0.0' },
        },
      },
      null,
      2,
    )}\n`,
  )
  chmodSync(readOnlyMirror, 0o444)

  writeFileSync(
    writableManifest,
    `${JSON.stringify(
      {
        tools: {
          delta: { version: '4.0.0' },
          beta: { version: '2.0.0' },
        },
      },
      null,
      2,
    )}\n`,
  )

  const warnings: string[] = []
  t.mock.method(console, 'warn', (msg: string) => {
    warnings.push(String(msg))
  })

  resetOutput(['--apply'])
  const code = await main()
  assert.equal(code, 0)

  const out = stdoutText()
  assert.match(out, /--- \.config\/external-tools\.json \(sort\)/)
  assert.match(out, /--- \.config\/repo\/external-tools\.json \(sort\)/)
  assert.match(out, /Wrote \.config\/repo\/external-tools\.json/)
  assert.doesNotMatch(out, /Wrote \.config\/external-tools\.json/)

  const parsed = JSON.parse(readFileSync(writableManifest, 'utf8')) as {
    tools: Record<string, unknown>
  }
  assert.deepEqual(Object.keys(parsed.tools), ['beta', 'delta'])

  assert.equal(warnings.length, 2)
  assert.match(warnings[0]!, /\[external-tools-are-sorted\] --fix skipped 1/)
  assert.match(warnings[1]!, /\.config\/external-tools\.json/)
})

test('main --apply rethrows write errors when --target is explicitly named', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sort-ro-target-'))
  const target = path.join(dir, 'readonly.json')
  t.after(() => {
    chmodSync(target, 0o644)
    rmSync(dir, { recursive: true, force: true })
  })

  writeFileSync(
    target,
    `${JSON.stringify(
      {
        tools: {
          zeta: { version: '2.0.0' },
          alpha: { version: '1.0.0' },
        },
      },
      null,
      2,
    )}\n`,
  )
  chmodSync(target, 0o444)

  resetOutput()
  await assert.rejects(() => main({ argv: ['--target', target, '--apply'] }))
})

test('sort CLI entrypoint serves --describe, --help, and applies sort against a temp manifest', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sort-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRes = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(
    describeRes.stdout,
    /sort external-tools\.json tool keys alphanumerically/,
  )

  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/external-tools\/sort\.mts/,
  )

  const target = path.join(dir, 'tools.json')
  writeFileSync(
    target,
    `${JSON.stringify(
      {
        tools: {
          zeta: { version: '2.0.0' },
          alpha: { version: '1.0.0' },
        },
      },
      null,
      2,
    )}\n`,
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
      '--target',
      target,
      '--apply',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 0, runRes.stderr)
  assert.match(runRes.stdout, /Wrote tools\.json/)

  const parsed = JSON.parse(readFileSync(target, 'utf8')) as {
    tools: Record<string, unknown>
  }
  assert.deepEqual(Object.keys(parsed.tools), ['alpha', 'zeta'])
})

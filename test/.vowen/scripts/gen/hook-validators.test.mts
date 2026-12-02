import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as HookValidatorsModule from '../../../../.vowen/scripts/gen/hook-validators.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/gen/hook-validators.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_PATHS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/paths.mts', import.meta.url),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-validators-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const pathsMockPath = path.join(harnessDir, 'paths-mock.mts')
writeFileSync(
  pathsMockPath,
  `export * from ${JSON.stringify(REAL_PATHS_URL)}
import {
  HOOK_VALIDATORS_PATH as REAL_HOOK_VALIDATORS_PATH,
  REPO_ROOT as REAL_REPO_ROOT,
  VOWEN_HOOKS_DIR as REAL_VOWEN_HOOKS_DIR,
} from ${JSON.stringify(REAL_PATHS_URL)}
export let REPO_ROOT = REAL_REPO_ROOT
export let VOWEN_HOOKS_DIR = REAL_VOWEN_HOOKS_DIR
export let HOOK_VALIDATORS_PATH = REAL_HOOK_VALIDATORS_PATH
export function __setTestPaths(next) {
  REPO_ROOT = next.repoRoot
  VOWEN_HOOKS_DIR = next.hooksDir
  HOOK_VALIDATORS_PATH = next.validatorsPath
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === SCRIPT_URL && specifier === '../paths.mts') {
      return { shortCircuit: true, url: pathToFileURL(pathsMockPath).href }
    }
    return nextResolve(specifier, ctx)
  },
})

const pathsMock = (await import(pathToFileURL(pathsMockPath).href)) as {
  __setTestPaths: (next: {
    repoRoot: string
    hooksDir: string
    validatorsPath: string
  }) => void
}

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode
let validatorsMod: typeof HookValidatorsModule
let describeStdout = ''
{
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      describeStdout += String(chunk)
      return true
    },
  )
  process.argv = [process.execPath, SCRIPT_PATH, '--describe']
  try {
    validatorsMod = await import(SCRIPT_URL)
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const { main, renderHookValidators, SCRIPT_META, writeHookValidators } =
  validatorsMod

function makeTempRepo(t: test.TestContext): {
  repoRoot: string
  hooksDir: string
  validatorsPath: string
} {
  const repoRoot = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-validators-test-')),
  )
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }))
  const hooksDir = path.join(repoRoot, '.claude', 'hooks', 'vowen')
  const validatorsPath = path.join(
    hooksDir,
    '_shared',
    'validators.generated.mts',
  )
  return { repoRoot, hooksDir, validatorsPath }
}

function seedHookSource(hooksDir: string, name = 'sample'): void {
  const hookDir = path.join(hooksDir, name)
  mkdirSync(hookDir, { recursive: true })
  mkdirSync(path.join(hooksDir, '_shared'), { recursive: true })
  writeFileSync(path.join(hookDir, 'index.mts'), 'export const ok = true\n')
}

test('entrypoint runs runMain on --describe and exports SCRIPT_META', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(describeStdout, /ahead-of-time ATA validator/u)
})

test('renderHookValidators strips whitespace-only lines and exports checkToolsConfig', () => {
  const source = renderHookValidators()
  assert.ok(source.includes('export { isValid as checkToolsConfig }'))
  assert.equal(/^[\t ]+$/mu.test(source), false)
})

test('writeHookValidators skips bundle-only repos and writes primary + template mirror when present', t => {
  const paths = makeTempRepo(t)
  pathsMock.__setTestPaths(paths)

  writeHookValidators()
  assert.equal(existsSync(paths.validatorsPath), false)

  seedHookSource(paths.hooksDir)
  writeHookValidators()
  assert.equal(existsSync(paths.validatorsPath), true)
  const templateValidators = path.join(
    paths.repoRoot,
    'packages',
    'ai',
    'catalog',
    'hooks',
    'vowen',
    '_shared',
    'validators.generated.mts',
  )
  assert.equal(existsSync(templateValidators), false)

  mkdirSync(path.dirname(templateValidators), { recursive: true })
  writeHookValidators()
  assert.equal(existsSync(templateValidators), true)
  assert.equal(
    readFileSync(templateValidators, 'utf8'),
    readFileSync(paths.validatorsPath, 'utf8'),
  )
})

test('main handles bundle-only skip and source generation logging', t => {
  const paths = makeTempRepo(t)
  pathsMock.__setTestPaths(paths)
  const logs: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    logs.push(String(chunk))
    return true
  })

  main()
  assert.match(logs.join(''), /no vowen hook source \(bundle-only\)/u)
  assert.equal(existsSync(paths.validatorsPath), false)

  logs.length = 0
  seedHookSource(paths.hooksDir)
  main()
  assert.equal(existsSync(paths.validatorsPath), true)
  assert.match(logs.join(''), /1 ahead-of-time validator/u)
})

test('CLI child process executes entrypoint against isolated temp repo via registerHooks', t => {
  const paths = makeTempRepo(t)
  seedHookSource(paths.hooksDir)

  const childPathsMock = path.join(paths.repoRoot, 'child-paths.mjs')
  const preloadPath = path.join(paths.repoRoot, 'preload.mjs')
  writeFileSync(
    childPathsMock,
    `export * from ${JSON.stringify(REAL_PATHS_URL)}
export const REPO_ROOT = ${JSON.stringify(paths.repoRoot)}
export const VOWEN_HOOKS_DIR = ${JSON.stringify(paths.hooksDir)}
export const HOOK_VALIDATORS_PATH = ${JSON.stringify(paths.validatorsPath)}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(SCRIPT_URL)} && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childPathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /ahead-of-time ATA validator/u)

  const runRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(runRes.status, 0, runRes.stderr)
  assert.equal(existsSync(paths.validatorsPath), true)
  assert.match(runRes.stdout, /1 ahead-of-time validator/u)
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as ListModuleNamespace from '../../../../.vowen/scripts/external-tools/list.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const LIST_PATH = path.join(REPO_ROOT, '.vowen/scripts/external-tools/list.mts')
const LIST_URL = pathToFileURL(LIST_PATH).href
const SHARED_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/external-tools/_shared.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/process/script-output.mts'),
).href

const VIRTUAL_SHARED_URL = 'vowen-test://external-tools-shared-proxy.mjs'
const VIRTUAL_SCRIPT_OUTPUT_URL = 'vowen-test://list-script-output-proxy.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './_shared.mts' && context.parentURL === LIST_URL) {
      return { url: VIRTUAL_SHARED_URL, shortCircuit: true }
    }
    if (
      specifier === '../process/script-output.mts' &&
      context.parentURL === LIST_URL
    ) {
      return { url: VIRTUAL_SCRIPT_OUTPUT_URL, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === VIRTUAL_SHARED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(SHARED_URL)};
          export * from ${JSON.stringify(SHARED_URL)};
          export function resolveTargets(options) {
            if (globalThis.__vowenListTestForceEmptyTargets) {
              return [];
            }
            return real.resolveTargets(options);
          }
        `,
      }
    }
    if (url === VIRTUAL_SCRIPT_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(SCRIPT_OUTPUT_URL)};
          export * from ${JSON.stringify(SCRIPT_OUTPUT_URL)};
          export function getScriptLogger(options) {
            const realLogger = real.getScriptLogger(options);
            const capture = () => globalThis.__vowenListTestCapture;
            return {
              info(msg) {
                const c = capture();
                if (c) { c.stdout += msg + '\\n'; } else { realLogger.info(msg); }
              },
              log(msg) {
                const c = capture();
                if (c) { c.stdout += msg + '\\n'; } else { realLogger.log(msg); }
              },
              warn(msg) {
                const c = capture();
                if (c) { c.stderr += msg + '\\n'; } else { realLogger.warn(msg); }
              },
              error(msg) {
                const c = capture();
                if (c) { c.stderr += msg + '\\n'; } else { realLogger.error(msg); }
              },
              fail(msg) {
                const c = capture();
                if (c) { c.stderr += msg + '\\n'; } else { realLogger.fail(msg); }
              },
            };
          }
          export function writeScriptStdout(...args) {
            const c = globalThis.__vowenListTestCapture;
            if (c) {
              c.stdout += String(args[0]);
              return true;
            }
            return real.writeScriptStdout(...args);
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

type ListModule = typeof ListModuleNamespace
let cachedListModule: ListModule | undefined

async function loadListModule(): Promise<ListModule> {
  if (!cachedListModule) {
    cachedListModule = (await import(LIST_URL)) as ListModule
  }
  return cachedListModule
}

interface OutputCapture {
  stdout: string
  stderr: string
}

function captureOutput(t: test.TestContext): OutputCapture {
  const capture: OutputCapture = { stdout: '', stderr: '' }
  const g = globalThis as {
    __vowenListTestCapture?: OutputCapture | undefined
  }
  g.__vowenListTestCapture = capture
  t.after(() => {
    g.__vowenListTestCapture = undefined
  })
  return capture
}

function setForceEmptyTargets(value: boolean): void {
  ;(
    globalThis as { __vowenListTestForceEmptyTargets?: boolean }
  ).__vowenListTestForceEmptyTargets = value
}

test('parseArgs parses defaults, --target, and rejects missing or unknown flags', async t => {
  const { parseArgs } = await loadListModule()
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })

  process.argv = ['node', LIST_PATH, '--target', 'custom.json', '--json']
  assert.deepEqual(parseArgs(), { target: 'custom.json' })

  assert.deepEqual(parseArgs([]), { target: undefined })
  assert.deepEqual(parseArgs(['--target', 'manifest.json']), {
    target: 'manifest.json',
  })

  assert.throws(() => parseArgs(['--target']), /--target requires a value/)
  assert.throws(() => parseArgs(['--bogus']), /Unknown argument: --bogus/)
})

test('main lists tools from a target manifest and skips unreadable targets', async t => {
  const { main } = await loadListModule()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-list-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const manifestPath = path.join(dir, 'external-tools.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      tools: {
        alpha: {
          origin: 'gh-asset',
          repository: 'github:owner/alpha',
          version: '1.2.3',
          tag: 'v1.2.3',
          platforms: {
            'linux-x64': { asset: 'alpha.tgz', integrity: 'sha512-abc' },
          },
        },
        beta: {
          purl: 'pkg:npm/beta-cli@2.0.0',
        },
      },
    }),
    'utf8',
  )

  const capture = captureOutput(t)
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
  process.argv = ['node', LIST_PATH, '--target', manifestPath]

  const code = await main()
  assert.equal(code, 0)
  assert.match(capture.stdout, /alpha\s+1\.2\.3\s+\(github:gh-asset\)/)
  assert.match(capture.stdout, /beta\s+2\.0\.0\s+\(purl:npm\)/)
  assert.equal(capture.stderr, '')

  const missingPath = path.join(dir, 'missing.json')
  capture.stdout = ''
  capture.stderr = ''
  const missingCode = await main(['--target', missingPath])
  assert.equal(missingCode, 0)
  assert.equal(capture.stdout, '')
  assert.match(capture.stderr, /Skipping unreadable/)
})

test('main returns 1 when no manifests are found', async t => {
  const { main } = await loadListModule()
  const capture = captureOutput(t)
  setForceEmptyTargets(true)
  t.after(() => {
    setForceEmptyTargets(false)
  })

  const code = await main([])
  assert.equal(code, 1)
  assert.match(capture.stderr, /No external-tools\.json manifests found\./)
})

test('CLI entrypoint executes main via subprocess with --target and --describe', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-list-cli-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const manifestPath = path.join(dir, 'tools.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      tools: {
        gamma: { version: '0.9.0' },
      },
    }),
    'utf8',
  )

  const describeResult = spawnSync(
    process.execPath,
    [LIST_PATH, '--describe'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(describeResult.status, 0)
  assert.match(describeResult.stdout, /print every external tool/)

  const runResult = spawnSync(
    process.execPath,
    [LIST_PATH, '--target', manifestPath],
    { encoding: 'utf8' },
  )
  assert.equal(runResult.status, 0)
  assert.match(runResult.stdout, /gamma\s+0\.9\.0\s+\(version\)/)
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type * as PublishModuleNamespace from '../../../../../.vowen/scripts/package/python/publish.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/package/python/publish.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

type PublishModule = typeof PublishModuleNamespace

test('importing publish.mts does not invoke main() and exports SCRIPT_META', async t => {
  const stderrMock = t.mock.method(process.stderr, 'write', () => true)
  const mod = (await import(SCRIPT_URL)) as PublishModule

  assert.equal(stderrMock.mock.callCount(), 0)
  assert.equal(typeof mod.pythonPublisherImplementationMessage, 'function')
  assert.equal(typeof mod.main, 'function')
  assert.deepEqual(mod.SCRIPT_META, {
    describe: 'publish Python distributions to PyPI through trusted publishing',
    help: 'Usage: node .vowen/scripts/package/python/publish.mts\n\nThis entrypoint is reserved. It prints the implementation brief and exits 1 until the PyPI publisher is implemented.',
    json: 'result',
  })
})

test('pythonPublisherImplementationMessage returns the full PyPI implementation brief', async () => {
  const mod = (await import(SCRIPT_URL)) as PublishModule
  const message = mod.pythonPublisherImplementationMessage()
  const lines = message.split('\n')

  assert.equal(
    lines[0],
    'Python publishing is not implemented. No artifact was uploaded.',
  )
  assert.equal(
    lines[2],
    'Implement the PyPI release path before replacing this stub:',
  )
  for (let step = 1; step <= 7; step += 1) {
    assert.ok(
      lines.some(line => line.startsWith(`${String(step)}. `)),
      `expected step ${String(step)} in brief`,
    )
  }
  assert.match(message, /\.vowen\/scripts\/registry\/python\//u)
  assert.match(message, /\.vowen\/scripts\/workflow\/python\/publish\.mts/u)
  assert.match(message, /PyPI Trusted Publishing/u)
  assert.match(message, /Suggested starting points:/u)
})

test('main logs the implementation brief to stderr and returns 1', async t => {
  const mod = (await import(SCRIPT_URL)) as PublishModule
  const stderrChunks: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })

  const exitCode = mod.main()

  assert.equal(exitCode, 1)
  assert.equal(
    stderrChunks.join(''),
    `${mod.pythonPublisherImplementationMessage()}\n`,
  )
})

test('top-level entrypoint invokes runMain with main callback when isMainModule is true', async t => {
  const capturedCalls: Array<{ fn: () => number; meta: unknown }> = []
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === `${SCRIPT_URL}?as-main=1`) {
        if (specifier === '../../process/is-main-module.mts') {
          return { shortCircuit: true, url: 'mock:python-publish-is-main' }
        }
        if (specifier === '../../process/main/run.mts') {
          return { shortCircuit: true, url: 'mock:python-publish-run-main' }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:python-publish-is-main') {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export function isMainModule() { return true }',
        }
      }
      if (url === 'mock:python-publish-run-main') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const key = Symbol.for('vowen.test.pythonPublishRunMainCalls')
            export function runMain(fn, meta) {
              globalThis[key].push({ fn, meta })
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
  const stateKey = Symbol.for('vowen.test.pythonPublishRunMainCalls')
  const globals = globalThis as Record<PropertyKey, unknown>
  globals[stateKey] = capturedCalls
  t.after(() => {
    delete globals[stateKey]
    hooks.deregister()
  })

  const mod = (await import(`${SCRIPT_URL}?as-main=1`)) as PublishModule

  assert.equal(capturedCalls.length, 1)
  const call = capturedCalls[0]!
  assert.deepEqual(call.meta, mod.SCRIPT_META)

  const stderrChunks: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })
  assert.equal(call.fn(), 1)
  assert.equal(
    stderrChunks.join(''),
    `${mod.pythonPublisherImplementationMessage()}\n`,
  )
})

test('CLI entrypoint fails closed on direct run and handles --describe, --help, and --json', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-python-publish-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const mod = (await import(SCRIPT_URL)) as PublishModule

  const directRun = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(directRun.status, 1)
  assert.equal(directRun.stdout, '')
  assert.equal(
    directRun.stderr,
    `${mod.pythonPublisherImplementationMessage()}\n`,
  )

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
    version: string
  }
  assert.equal(manifest.name, 'publish.mts')
  assert.equal(manifest.description, mod.SCRIPT_META.describe)
  assert.equal(manifest.version, '0.0.0')

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.equal(
    helpRun.stdout.trim(),
    `${mod.SCRIPT_META.describe}\n\n${mod.SCRIPT_META.help}`,
  )

  const jsonRun = spawnSync(process.execPath, [SCRIPT_PATH, '--json'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(jsonRun.status, 1)
  assert.equal(
    jsonRun.stderr,
    `${mod.pythonPublisherImplementationMessage()}\n`,
  )
  const jsonResult = JSON.parse(jsonRun.stdout) as {
    exitCode: number
    ok: boolean
  }
  assert.equal(jsonResult.exitCode, 1)
  assert.equal(jsonResult.ok, false)
})

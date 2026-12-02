import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { git } from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/git.mts'
import {
  outcomes,
  queueJob,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/worker.mts'
import type * as RunModule from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/run.mts'

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../../../template/base/universal/.git-hooks/_shared/followup/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href

const MOCK_KEY = Symbol.for('vowen.followup.run.spawnMock')
const childMockUrl = 'mock:run-test-child-process'

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === RUN_URL && specifier === 'node:child_process') {
      return { shortCircuit: true, url: childMockUrl }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === childMockUrl) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import * as realChildProcess from 'node:child_process'
          export * from 'node:child_process'
          export function spawn(cmd, args, opts) {
            const mock = globalThis[Symbol.for('vowen.followup.run.spawnMock')]
            if (mock) {
              return mock(cmd, args, opts)
            }
            return realChildProcess.spawn(cmd, args, opts)
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
})

const runMod = (await import(RUN_URL)) as typeof RunModule

function initRepo(t: test.TestContext): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.name', 'Test'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(path.join(root, 'image.png'), 'png')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'init'])
  return root
}

test('main handles --help, invalid arguments, status, and --worker', async t => {
  const root = initRepo(t)
  const logs: string[] = []
  const origLog = console.log
  const origCwd = process.cwd()
  const origWorker = process.env['QUALITY_FOLLOWUP_WORKER']
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
  }
  t.after(() => {
    console.log = origLog
    process.chdir(origCwd)
    if (origWorker === undefined) {
      delete process.env['QUALITY_FOLLOWUP_WORKER']
    } else {
      process.env['QUALITY_FOLLOWUP_WORKER'] = origWorker
    }
  })

  await runMod.main(['--help'])
  assert.match(
    logs[0] ?? '',
    /Usage: node \.git-hooks\/_shared\/followup\/run\.mts/,
  )

  await assert.rejects(
    runMod.main(['invalid']),
    /Expected no arguments, status, or --help\./,
  )
  await assert.rejects(
    runMod.main(['status', 'extra']),
    /Expected no arguments, status, or --help\./,
  )

  process.chdir(root)
  await runMod.main(['status'])
  assert.deepEqual(JSON.parse(logs[1] ?? 'null'), [])

  const job = queueJob(root)!
  assert.ok(job)
  await runMod.main(['--worker', job.directory])
  assert.equal(process.env['QUALITY_FOLLOWUP_WORKER'], '1')
  assert.deepEqual(
    outcomes(root).map(entry => entry.state),
    ['unchanged'],
  )
})

test('schedule queues detached worker, handles spawn errors, and skips when job is undefined', async t => {
  const root = initRepo(t)
  const spawnCalls: Array<{
    command: string
    args: string[]
    options: Record<string, unknown>
    child: EventEmitter & { unrefCalls: number; unref: () => void }
  }> = []

  ;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => {
    const child = Object.assign(new EventEmitter(), {
      unrefCalls: 0,
      unref() {
        child.unrefCalls += 1
      },
    })
    spawnCalls.push({ command, args, options, child })
    return child
  }

  const origCwd = process.cwd()
  const origLog = console.log
  const origWorker = process.env['QUALITY_FOLLOWUP_WORKER']
  const logs: string[] = []
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
  }
  t.after(() => {
    console.log = origLog
    process.chdir(origCwd)
    if (origWorker === undefined) {
      delete process.env['QUALITY_FOLLOWUP_WORKER']
    } else {
      process.env['QUALITY_FOLLOWUP_WORKER'] = origWorker
    }
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  delete process.env['QUALITY_FOLLOWUP_WORKER']
  process.chdir(root)
  await runMod.main([])

  assert.equal(spawnCalls.length, 1)
  const call = spawnCalls[0]!
  assert.equal(call.command, process.execPath)
  assert.equal(call.args[1], '--worker')
  assert.equal(call.options['detached'], true)
  assert.equal(call.child.unrefCalls, 1)
  assert.match(logs[0] ?? '', /\[follow-up\] Queued /)

  call.child.emit('error', new Error('spawn failed'))
  const [result] = outcomes(root)
  assert.equal(result?.state, 'failed')
  assert.equal(result?.message, 'spawn failed')
  assert.ok(
    readFileSync(path.join(call.args[2]!, 'worker.log'), 'utf8') !== undefined,
  )

  runMod.schedule(root)
  assert.equal(spawnCalls.length, 1)
})

test('isMainModule and CLI entrypoint handle success and failure exit codes', t => {
  assert.equal(Boolean(runMod.isMainModule(RUN_URL)), false)
  const origArgv1 = process.argv[1]
  t.after(() => {
    process.argv[1] = origArgv1
  })
  process.argv[1] = RUN_PATH
  assert.equal(Boolean(runMod.isMainModule(RUN_URL)), true)

  const helpRes = spawnSync(process.execPath, [RUN_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: node/)

  const badArgRes = spawnSync(process.execPath, [RUN_PATH, 'bad-arg'], {
    encoding: 'utf8',
  })
  assert.equal(badArgRes.status, 0)
  assert.match(
    badArgRes.stderr,
    /\[follow-up\] Error: Expected no arguments, status, or --help\./,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const badWorkerRes = spawnSync(
    process.execPath,
    [RUN_PATH, '--worker', path.join(dir, 'missing')],
    { encoding: 'utf8' },
  )
  assert.equal(badWorkerRes.status, 1)
  assert.match(badWorkerRes.stderr, /\[follow-up\]/)
})

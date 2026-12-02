import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const repoRoot = path.resolve(import.meta.dirname, '../../../../../../../../..')
const sharedDir = path.join(
  repoRoot,
  'packages/ai/catalog/hooks/vowen/_shared',
)

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ccbg-mock-'))
const mockChildProcess = path.join(tempDir, 'child-process.mjs')
writeFileSync(
  mockChildProcess,
  `export function spawnSyncSanitized(command, args, options) {
  const fn = globalThis.__vowenTestSpawnSyncSanitized
  if (!fn) {
    return { status: 1, stdout: '', stderr: '' }
  }
  return fn(command, args, options)
}
`,
)

const mockProcess = path.join(tempDir, 'process-win32.mjs')
writeFileSync(
  mockProcess,
  `export default {
  platform: 'win32',
  env: { SYSTEMROOT: 'C:\\\\Windows' },
}
`,
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(
        '/template/base/conditional/cargo/.claude/hooks/vowen/',
      )
    ) {
      if (specifier.startsWith('../_shared/')) {
        const target = path.join(
          sharedDir,
          specifier.slice('../_shared/'.length),
        )
        return { shortCircuit: true, url: pathToFileURL(target).href }
      }
      if (specifier.endsWith('/.vowen/scripts/process/child-process.mts')) {
        return { shortCircuit: true, url: pathToFileURL(mockChildProcess).href }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { check, checkCommand, commandMatchesBuild, countInFlight, hook } =
  await import('../../../../../../../../../template/base/conditional/cargo/.claude/hooks/vowen/concurrent-cargo-build-guard/index.mts')

test.after(() => {
  delete (globalThis as Record<string, unknown>).__vowenTestSpawnSyncSanitized
  rmSync(tempDir, { recursive: true, force: true })
})

test('commandMatchesBuild identifies release builds and skips non-release commands', () => {
  assert.equal(
    commandMatchesBuild('cargo build --release')?.label,
    'cargo build --release',
  )
  assert.equal(
    commandMatchesBuild('cargo b -r')?.label,
    'cargo build --release',
  )
  assert.equal(commandMatchesBuild('pnpm build:prod')?.label, 'pnpm build:prod')
  assert.equal(
    commandMatchesBuild('pnpm run build:prod')?.label,
    'pnpm build:prod',
  )
  assert.equal(
    commandMatchesBuild('node scripts/build.mts --prod')?.label,
    'node scripts/build.mts --prod',
  )
  assert.equal(
    commandMatchesBuild('node tools/scripts/build.mts --prod')?.label,
    'node scripts/build.mts --prod',
  )

  assert.equal(commandMatchesBuild('cargo check --release'), undefined)
  assert.equal(commandMatchesBuild('cargo build'), undefined)
  assert.equal(commandMatchesBuild('pnpm test'), undefined)
  assert.equal(commandMatchesBuild('node scripts/other.mts --prod'), undefined)
  assert.equal(commandMatchesBuild('echo "cargo build --release"'), undefined)
})

test('countInFlight parses process count from mocked process probe', async () => {
  const g = globalThis as Record<string, unknown>
  g.__vowenTestSpawnSyncSanitized = (command: string, args: string[]) => {
    assert.equal(command, 'pgrep')
    assert.deepEqual(args, ['-f', 'cargo (build|b).*(--release|-r)'])
    return { status: 0, stdout: '101\n202\n', stderr: '' }
  }
  assert.equal(countInFlight('cargo (build|b).*(--release|-r)'), 2)

  g.__vowenTestSpawnSyncSanitized = () => ({
    status: 1,
    stdout: '',
    stderr: '',
  })
  assert.equal(countInFlight('cargo (build|b).*(--release|-r)'), 0)
  delete g.__vowenTestSpawnSyncSanitized

  const targetUrl = pathToFileURL(
    path.join(
      repoRoot,
      'template/base/conditional/cargo/.claude/hooks/vowen/concurrent-cargo-build-guard/index.mts',
    ),
  ).href
  const workerResult = await new Promise<number[]>((resolve, reject) => {
    const worker = new Worker(
      `
      import assert from 'node:assert/strict'
      import { registerHooks } from 'node:module'
      import path from 'node:path'
      import { pathToFileURL } from 'node:url'
      import { parentPort, workerData } from 'node:worker_threads'

      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL?.includes('/template/base/conditional/cargo/.claude/hooks/vowen/')) {
            if (specifier.startsWith('../_shared/')) {
              return { shortCircuit: true, url: pathToFileURL(path.join(workerData.sharedDir, specifier.slice('../_shared/'.length))).href }
            }
            if (specifier.endsWith('/.vowen/scripts/process/child-process.mts')) {
              return { shortCircuit: true, url: pathToFileURL(workerData.mockChildProcess).href }
            }
            if (specifier === 'node:process') {
              return { shortCircuit: true, url: pathToFileURL(workerData.mockProcess).href }
            }
          }
          return nextResolve(specifier, context)
        },
      })

      const mod = await import(workerData.targetUrl)
      globalThis.__vowenTestSpawnSyncSanitized = (command, args, options) => {
        assert.equal(command, 'powershell.exe')
        assert.equal(args[0], '-NoLogo')
        assert.equal(options.env?.VOWEN_PROCESS_PATTERN, 'cargo (build|b).*(--release|-r)')
        return { status: 0, stdout: '3\\r\\n', stderr: '' }
      }
      const c1 = mod.countInFlight('cargo (build|b).*(--release|-r)')
      globalThis.__vowenTestSpawnSyncSanitized = () => ({ status: 0, stdout: 'bad', stderr: '' })
      const c2 = mod.countInFlight('cargo (build|b).*(--release|-r)')
      parentPort.postMessage([c1, c2])
      `,
      {
        eval: true,
        workerData: { sharedDir, mockChildProcess, mockProcess, targetUrl },
      },
    )
    worker.on('message', resolve)
    worker.on('error', reject)
  })
  assert.deepEqual(workerResult, [3, 0])
})

test('checkCommand, check, and hook allow idle builds and block concurrent release builds', async () => {
  assert.equal(
    checkCommand('cargo check', { tool_name: 'Bash', tool_input: {} }),
    undefined,
  )
  assert.equal(
    checkCommand(
      'cargo build --release',
      { tool_name: 'Bash', tool_input: {} },
      { countProcesses: () => 0 },
    ),
    undefined,
  )

  const blocked = checkCommand(
    'cargo build --release',
    { tool_name: 'Bash', tool_input: {} },
    { countProcesses: () => 2 },
  )
  assert.equal(blocked?.kind, 'block')
  assert.match(blocked?.message ?? '', /2 process\(es\) matching/)

  const g = globalThis as Record<string, unknown>
  g.__vowenTestSpawnSyncSanitized = () => ({
    status: 0,
    stdout: '999\n',
    stderr: '',
  })
  try {
    const checkBlocked = await check({
      tool_name: 'Bash',
      tool_input: { command: 'pnpm build:prod' },
    })
    assert.equal(checkBlocked?.kind, 'block')

    const hookBlocked = await hook.invoke({
      tool_name: 'Bash',
      tool_input: { command: 'cargo b --release' },
    })
    assert.equal(hookBlocked?.kind, 'block')
    assert.match(
      hookBlocked?.message ?? '',
      /Allow concurrent-cargo-build bypass/,
    )
  } finally {
    delete g.__vowenTestSpawnSyncSanitized
  }

  assert.deepEqual(hook.bypass, ['concurrent-cargo-build'])
  assert.equal(hook.event, 'PreToolUse')
  assert.deepEqual(hook.matcher, ['Bash'])
  assert.equal(hook.type, 'guard')
})

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import test from 'node:test'

const SPAWN_MOCK_KEY = Symbol.for('vowen.test.scratch-renderer.spawn')
const BIN_PATH_MOCK_KEY = Symbol.for(
  'vowen.test.scratch-renderer.nodeModulesBinPath',
)

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options: Record<string, unknown>,
  stdinText: string,
) => {
  code?: number | null
  emitError?: Error
  stderr?: string
  stdout?: string
}

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/ai/browser/scratch-renderer.mts')
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock://scratch-child-process.mjs' }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock://scratch-paths.mjs' }
      }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock://scratch-paths.mjs') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function nodeModulesBinPath(name) {
          return globalThis[Symbol.for('vowen.test.scratch-renderer.nodeModulesBinPath')](name)
        }`,
      }
    }
    if (url === 'mock://scratch-child-process.mjs') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `import { EventEmitter } from 'node:events'
        export function spawn(command, args, options) {
          const child = new EventEmitter()
          child.stdout = new EventEmitter()
          child.stderr = new EventEmitter()
          const chunks = []
          child.stdin = {
            end(data) {
              if (data !== undefined) chunks.push(String(data))
              const stdinText = chunks.join('')
              queueMicrotask(() => {
                const handler = globalThis[Symbol.for('vowen.test.scratch-renderer.spawn')]
                const result = handler(command, args, options, stdinText)
                if (result.emitError) {
                  child.emit('error', result.emitError)
                  return
                }
                if (result.stdout) {
                  child.stdout.emit('data', Buffer.from(result.stdout))
                }
                if (result.stderr) {
                  child.stderr.emit('data', Buffer.from(result.stderr))
                }
                child.emit('close', result.code ?? 0)
              })
            },
          }
          return child
        }`,
      }
    }
    return nextLoad(url, ctx)
  },
})

const { openScratchRenderer } =
  await import('../../../../../.vowen/scripts/ai/browser/scratch-renderer.mts')

function setupMocks(handler: SpawnHandler, t: test.TestContext): void {
  const g = globalThis as Record<symbol, unknown>
  g[BIN_PATH_MOCK_KEY] = (name: string) => `/mock-bin/${name}`
  g[SPAWN_MOCK_KEY] = handler
  t.after(() => {
    delete g[BIN_PATH_MOCK_KEY]
    delete g[SPAWN_MOCK_KEY]
  })
}

test('openScratchRenderer forwards page, locator, option flags, and close commands', async t => {
  const recorded: Array<{
    args: readonly string[]
    command: string
    stdinText: string
  }> = []

  setupMocks((command, args, _options, stdinText) => {
    recorded.push({ args, command, stdinText })
    if (args.includes('eval')) {
      if (stdinText.includes('querySelector')) {
        return { stdout: JSON.stringify({ x: 1, y: 2, width: 30, height: 40 }) }
      }
      if (stdinText === 'raw-text') {
        return { stdout: 'plain-output' }
      }
      return { stdout: JSON.stringify({ ok: true }) }
    }
    return { stdout: '' }
  }, t)

  const session = await openScratchRenderer({
    headless: false,
    theme: 'dark',
  })

  await session.page.goto('https://example.com')
  await session.page.screenshot({ path: 'shot.png' })
  await session.page.screenshot({ path: 'full.png', fullPage: true })
  await session.page.setViewportSize({ width: 1280, height: 720 })
  await session.page.waitForTimeout(50)
  await session.page.keyboard.press('Enter')
  await session.page.click('#submit')
  await session.page.fill('#email', 'user@example.com')
  await session.page.waitForSelector('#done')
  await session.page.waitForText('Ready')

  const loc = session.page.locator('#box').first()
  const box = await loc.boundingBox()
  assert.deepEqual(box, { x: 1, y: 2, width: 30, height: 40 })
  await loc.click()
  await loc.check()

  assert.deepEqual(await session.page.evaluate(() => ({ ok: true })), {
    ok: true,
  })
  assert.deepEqual(await session.page.evaluate(x => x, { n: 1 }), { ok: true })
  assert.equal(await session.page.evaluate('raw-text'), 'plain-output')

  await session.close()

  const sessionPrefix = recorded[0]!.args.slice(0, 2)
  assert.equal(sessionPrefix[0], '--session')
  assert.match(sessionPrefix[1]!, /^vowen-render-/u)
  assert.equal(recorded[0]!.command, '/mock-bin/agent-browser')
  assert.deepEqual(recorded[0]!.args.slice(2), [
    '--headed',
    '--color-scheme',
    'dark',
    'open',
    'https://example.com',
  ])
  assert.deepEqual(recorded[1]!.args.slice(2), [
    '--headed',
    '--color-scheme',
    'dark',
    'screenshot',
    'shot.png',
  ])
  assert.deepEqual(recorded[2]!.args.slice(2), [
    '--headed',
    '--color-scheme',
    'dark',
    'screenshot',
    '--full',
    'full.png',
  ])
  assert.deepEqual(recorded.at(-1)!.args.slice(2), [
    '--headed',
    '--color-scheme',
    'dark',
    'close',
  ])
})

test('openScratchRenderer defaults options, surfaces CLI/spawn errors, and ignores close failures', async t => {
  let mode: 'stderr' | 'code-only' | 'spawn-error' | 'ok' = 'stderr'

  setupMocks((_command, args) => {
    if (mode === 'spawn-error') {
      return { emitError: new Error('ENOENT mock') }
    }
    if (mode === 'stderr') {
      return { code: 2, stderr: 'bad command' }
    }
    if (mode === 'code-only') {
      return { code: 3, stderr: '' }
    }
    assert.equal(args.includes('--headed'), false)
    assert.equal(args.includes('--color-scheme'), false)
    return { code: 0, stdout: '' }
  }, t)

  const session = await openScratchRenderer()

  mode = 'stderr'
  await assert.rejects(
    () => session.page.goto('https://example.com'),
    /bad command/,
  )

  mode = 'code-only'
  await assert.rejects(() => session.page.click('#x'), /agent-browser exited 3/)

  mode = 'spawn-error'
  await assert.rejects(() => session.page.click('#x'), /ENOENT mock/)

  // close swallows rejection
  await session.close()

  mode = 'ok'
  await session.page.click('#y')
  assert.ok(EventEmitter)
})

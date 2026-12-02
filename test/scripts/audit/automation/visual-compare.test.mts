import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  capture,
  compare,
  image,
  main,
} from '../../../../scripts/audit/automation/visual-compare.mts'

test('image reads supported static image types and rejects unsupported extensions', async () => {
  const png = Buffer.from('image')
  for (const [file, mime] of [
    ['screen.png', 'image/png'],
    ['screen.svg', 'image/svg+xml'],
    ['screen.jpg', 'image/jpeg'],
    ['screen.webp', 'image/webp'],
  ] as const) {
    assert.equal(
      await image(file, { readFile: async () => png }),
      `data:${mime};base64,${png.toString('base64')}`,
    )
  }
  await assert.rejects(
    image('screen.gif', { readFile: async () => Buffer.alloc(0) }),
    /Expected PNG/,
  )
})

test('capture returns static files directly and cleans temporary screenshots after success', async () => {
  let executions: unknown[][] = []
  const cleaned: unknown[][] = []
  const deps = {
    readFile: async (file: string) => Buffer.from(file),
    mkdtemp: async () => '/tmp/vowen-visual-fixture',
    rm: async (...args: unknown[]) => {
      cleaned.push(args)
    },
    join: (...parts: string[]) => parts.join('/'),
    tmpdir: () => '/tmp',
    execFileSync: (...args: unknown[]) => {
      executions.push(args)
      return ''
    },
    nodePath: '/node',
  }
  assert.equal(
    await capture('/tmp/static.png', undefined, deps),
    'data:image/png;base64,' +
      Buffer.from('/tmp/static.png').toString('base64'),
  )
  assert.equal(executions.length, 0)
  const result = await capture('https://site.test/app', 'click Continue', {
    ...deps,
    readFile: async () => Buffer.from('png'),
  })
  assert.equal(result, 'data:image/png;base64,cG5n')
  assert.deepEqual((executions[0][1] as string[]).slice(1), [
    'https://site.test/app',
    '--out',
    '/tmp/vowen-visual-fixture/state.png',
    '--steps',
    'click Continue',
  ])
  assert.equal(cleaned.length, 1)
  await capture('page.html', undefined, {
    ...deps,
    readFile: async () => Buffer.from('rendered'),
    execFileSync: () => '',
    rm: async () => {
      cleaned.push([])
    },
  })
  assert.equal(cleaned.length, 2)
})

test('capture cleans temporary directory when the screenshot process fails', async () => {
  let removed = 0
  await assert.rejects(
    capture('page.html', undefined, {
      mkdtemp: async () => '/tmp/cap',
      rm: async () => {
        removed++
      },
      join: (...parts: string[]) => parts.join('/'),
      tmpdir: () => '/tmp',
      execFileSync: () => {
        throw Error('screenshot failed')
      },
    }),
    /screenshot failed/,
  )
  assert.equal(removed, 1)
})

test('compare renders Before and After at two sizes and closes the renderer', async () => {
  let closed = 0
  let sources: string[] = []
  const viewport: unknown[] = []
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const priorImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  const append = () => {}
  const documentStub = {
    body: { style: { cssText: '' }, append },
    createElement: () => ({ style: { cssText: '' }, append, textContent: '' }),
  }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: documentStub,
  })
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      style = {}
      src = ''
      decode = async () => {}
    },
  })
  const result = await compare(
    { before: 'before.png', after: 'after.png', out: 'comparison.png' },
    {
      readFile: async (file: string) => Buffer.from(file),
      openRenderer: async () => ({
        page: {
          goto: async () => {},
          setViewportSize: async (size: unknown) => viewport.push(size),
          evaluate: async (
            fn: (sources: string[]) => Promise<void>,
            args: string[],
          ) => {
            sources = args
            await fn(args)
          },
          screenshot: async ({ path }: { path: string }) =>
            assert.equal(path, 'comparison.png'),
        },
        close: async () => {
          closed++
        },
      }),
    },
  )
  if (priorDocument)
    Object.defineProperty(globalThis, 'document', priorDocument)
  else Reflect.deleteProperty(globalThis, 'document')
  if (priorImage) Object.defineProperty(globalThis, 'Image', priorImage)
  else Reflect.deleteProperty(globalThis, 'Image')
  assert.deepEqual(viewport, [{ width: 1040, height: 670 }])
  assert.deepEqual(sources, [
    'data:image/png;base64,YmVmb3JlLnBuZw==',
    'data:image/png;base64,YWZ0ZXIucG5n',
  ])
  assert.equal(result.out, 'comparison.png')
  assert.equal(closed, 1)
})

test('compare validates arguments and closes renderer after screenshot failure', async () => {
  await assert.rejects(compare({ before: 'a', after: 'b' }), /Use --before/)
  let closed = 0
  await assert.rejects(
    compare(
      { before: 'a.png', after: 'b.png', out: 'out.png' },
      {
        readFile: async () => Buffer.from('x'),
        openRenderer: async () => ({
          page: {
            goto: async () => {},
            setViewportSize: async () => {},
            evaluate: async () => {},
            screenshot: async () => {
              throw Error('write failed')
            },
          },
          close: async () => {
            closed++
          },
        }),
      },
    ),
    /write failed/,
  )
  assert.equal(closed, 1)
})

test('visual compare CLI entry maps steps options into capture', async () => {
  const calls: unknown[][] = []
  await main(
    [
      '--before',
      'a.html',
      '--before-steps',
      'click A',
      '--after',
      'b.webp',
      '--out',
      'out.png',
    ],
    {
      mkdtemp: async () => '/tmp/cli',
      rm: async () => {},
      join: (...parts: string[]) => parts.join('/'),
      tmpdir: () => '/tmp',
      execFileSync: (...args: unknown[]) => {
        calls.push(args)
        return ''
      },
      readFile: async () => Buffer.from('image'),
      openRenderer: async () => ({
        page: {
          goto: async () => {},
          setViewportSize: async () => {},
          evaluate: async () => {},
          screenshot: async () => {},
        },
        close: async () => {},
      }),
    },
  )
  assert.ok((calls[0][1] as string[]).includes('click A'))
})

test('visual compare executable rejects malformed CLI options', () => {
  const script = fileURLToPath(
    new URL(
      '../../../../scripts/audit/automation/visual-compare.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(process.execPath, [script, '--unknown-option'], {
    encoding: 'utf8',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Unknown option/)
})

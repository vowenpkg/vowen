import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const RENDERER_MOCK_KEY = Symbol.for(
  'vowen.test.query-chart.openScratchRenderer',
)

interface MockDocument {
  createElement(tag: string): {
    getContext(kind: string): {
      font: string
      measureText(text: string): { width: number }
    }
  }
}

interface MockScratchSession {
  close: () => Promise<void>
  page: {
    evaluate<T, A = undefined>(
      fn: ((arg: A) => T) | (() => T) | string,
      arg?: A,
    ): Promise<T>
  }
}

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/bench/query-chart.mts') &&
      specifier === '../ai/browser/scratch-renderer.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock://query-chart-scratch-renderer.mjs',
      }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock://query-chart-scratch-renderer.mjs') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function openScratchRenderer(options) {
          return globalThis[Symbol.for('vowen.test.query-chart.openScratchRenderer')](options)
        }`,
      }
    }
    return nextLoad(url, ctx)
  },
})

const { queryChart, wrapQueryNotes } =
  await import('../../../../.vowen/scripts/bench/query-chart.mts')
const { noteCodeFont, noteFont } =
  await import('../../../../.vowen/scripts/bench/chart-theme.mts')

function installMockRenderer(
  t: test.TestContext,
  factory: (options: unknown) => Promise<MockScratchSession>,
): void {
  const g = globalThis as Record<symbol, unknown>
  g[RENDERER_MOCK_KEY] = factory
  t.after(() => {
    delete g[RENDERER_MOCK_KEY]
  })
}

async function withMockDocument<T>(
  doc: MockDocument,
  fn: () => Promise<T> | T,
): Promise<T> {
  const g = globalThis as { document?: MockDocument | undefined }
  const hadDocument = Object.hasOwn(g, 'document')
  const previous = g.document
  g.document = doc
  try {
    return await fn()
  } finally {
    if (hadDocument) {
      g.document = previous
    } else {
      delete g.document
    }
  }
}

test('wrapQueryNotes wraps string and code-span notes using canvas font measurements', async t => {
  const calls: {
    options: unknown
    closed: number
    fonts: string[]
  } = {
    options: undefined,
    closed: 0,
    fonts: [],
  }

  installMockRenderer(t, async options => {
    calls.options = options
    return {
      close: async () => {
        calls.closed += 1
      },
      page: {
        evaluate: async (fn, arg) => {
          if (typeof fn === 'string') {
            throw new Error('unexpected string evaluation')
          }
          const context = {
            font: '',
            measureText(text: string) {
              calls.fonts.push(context.font)
              if (text === ' ') {
                return { width: 10 }
              }
              const charWidth = context.font === noteCodeFont ? 20 : 10
              return { width: text.length * charWidth }
            },
          }
          return await withMockDocument(
            {
              createElement(tag: string) {
                assert.equal(tag, 'canvas')
                return {
                  getContext(kind: string) {
                    assert.equal(kind, '2d')
                    return context
                  },
                }
              },
            },
            () => (fn as (input: unknown) => unknown)(arg) as never,
          )
        },
      },
    }
  })

  const superLongWord = 'x'.repeat(110) // 1100px > 1004px, tests width === 0 oversize word
  const wrapped = await wrapQueryNotes(
    [
      superLongWord,
      ['   ', { code: '   ' }, 'alpha', { code: 'beta' }],
      'gamma '.repeat(20),
    ],
    { breakBefore: [0, 1, 2] },
  )

  assert.deepEqual(calls.options, { headless: true })
  assert.equal(calls.closed, 1)
  assert.ok(calls.fonts.includes(noteFont))
  assert.ok(calls.fonts.includes(noteCodeFont))
  assert.deepEqual(wrapped[0], [superLongWord])
  assert.deepEqual(wrapped[1], ['alpha', ' ', { code: 'beta' }])
  assert.ok(wrapped.length >= 4)
  assert.equal(wrapped[2]!.filter(part => part === 'gamma').length, 16)
  assert.equal(wrapped[3]!.filter(part => part === 'gamma').length, 4)
})

test('wrapQueryNotes defaults options and closes the session if evaluation fails', async t => {
  let closed = 0
  let evaluateCount = 0

  installMockRenderer(t, async () => ({
    close: async () => {
      closed += 1
    },
    page: {
      evaluate: async (fn, arg) => {
        evaluateCount += 1
        if (evaluateCount === 2) {
          throw new Error('evaluation failed')
        }
        return await withMockDocument(
          {
            createElement: () => ({
              getContext: () => ({
                font: '',
                measureText: (text: string) => ({ width: text.length * 8 }),
              }),
            }),
          },
          () => (fn as (input: unknown) => unknown)(arg) as never,
        )
      },
    },
  }))

  const simple = await wrapQueryNotes(['one two'])
  assert.deepEqual(simple, [['one', ' ', 'two']])
  assert.equal(closed, 1)

  await assert.rejects(() => wrapQueryNotes(['three']), /evaluation failed/)
  assert.equal(closed, 2)
})

test('queryChart rejects invalid inputs with RangeError', async () => {
  const validRow = {
    selector: 'div > span',
    warm: [0.05, 0.1] as [number, number],
    cold: [0.2, 0.4] as [number, number],
  }
  const base = {
    names: ['Vowen', 'NWSAPI'] as [string, string],
    rows: [validRow],
    notes: ['Note 1', 'Note 2'],
  }

  const invalidCases: Array<Parameters<typeof queryChart>[0]> = [
    { ...base, names: ['OnlyOne'] as unknown as [string, string] },
    { ...base, names: ['A', 'B', 'C'] as unknown as [string, string] },
    { ...base, rows: [] },
    { ...base, notes: [] },
    { ...base, bottomPadding: -1 },
    { ...base, bottomPadding: Number.NaN },
    { ...base, bottomPadding: Number.POSITIVE_INFINITY },
    { ...base, metadataStart: 0.5 },
    { ...base, metadataStart: -1 },
    { ...base, metadataStart: 2 },
    {
      ...base,
      rows: [
        {
          selector: 'a',
          warm: [0.1] as unknown as [number, number],
          cold: [0.2, 0.3],
        },
      ],
    },
    {
      ...base,
      rows: [{ selector: 'a', warm: [0, 0.1], cold: [0.2, 0.3] }],
    },
    {
      ...base,
      rows: [{ selector: 'a', warm: [0.1, -0.2], cold: [0.2, 0.3] }],
    },
    {
      ...base,
      rows: [{ selector: 'a', warm: [0.1, 0.2], cold: [Number.NaN, 0.3] }],
    },
    {
      ...base,
      rows: [
        {
          selector: 'a',
          warm: [0.1, 0.2],
          cold: [0.2, Number.POSITIVE_INFINITY],
        },
      ],
    },
  ]

  for (const invalid of invalidCases) {
    await assert.rejects(() => queryChart(invalid), RangeError)
  }
})

test('queryChart renders single-decade defaults and faster/slower comparisons', async () => {
  const svg = await queryChart({
    names: ['Vowen', 'NWSAPI'],
    rows: [
      {
        selector: 'div.item',
        warm: [0.001, 0.001],
        cold: [0.001, 0.001],
      },
    ],
    notes: ['Plain note for Vowen & NWSAPI'],
  })

  assert.equal(svg.endsWith('\n'), true)
  assert.match(svg, /<title id="title">First matches<\/title>/)
  assert.match(svg, /Cold and warm first-query times\./)
  assert.match(svg, /1<tspan class="unit">μs<\/tspan>/)
  assert.match(svg, /10<tspan class="unit">μs<\/tspan>/)
  assert.match(svg, /1\.00<tspan class="unit">×<\/tspan> faster/)
})

test('queryChart renders multi-decade scales, metadata notes, and code spans', async () => {
  const svg = await queryChart({
    title: 'Query & Selector <Speed>',
    description: 'Custom "description" & details',
    names: ['Vowen', 'NWSAPI'],
    rows: [
      {
        selector: 'ul > li:first-child',
        warm: [0.005, 0.02],
        cold: [0.05, 0.2],
      },
      {
        selector: '[data-x="1"] & [data-y]',
        warm: [0.4, 0.1],
        cold: [2.5, 0.5],
      },
    ],
    notes: [
      ['Measured with ', { code: '@vowen/dom' }, ' vs NWSAPI'],
      'Node 26 · macOS',
    ],
    metadataStart: 1,
    bottomPadding: 24,
  })

  assert.equal(svg.endsWith('\n'), true)
  assert.match(
    svg,
    /<title id="title">Query &amp; Selector &lt;Speed&gt;<\/title>/,
  )
  assert.match(svg, /Custom &quot;description&quot; &amp; details/)
  assert.match(svg, /1<tspan class="unit">ms<\/tspan>/)
  assert.match(svg, /faster/)
  assert.match(svg, /slower/)
  assert.match(svg, /<tspan class="code">@vowen\/dom<\/tspan>/)
  assert.match(svg, /class="muted note metadata"/)
  assert.match(svg, /text-anchor="end"/)
})

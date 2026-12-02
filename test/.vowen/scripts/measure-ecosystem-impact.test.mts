import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { getDefaultLogger } from '../../../.vowen/scripts/logger/default.mts'

const IMPACT_MOCK_SYMBOL = Symbol.for(
  'vowen.test.measureEcosystemImpact.impactList',
)
const globals = globalThis as Record<symbol, unknown>

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-ecosystem-impact-'))
const tempCacheDir = path.join(tempRoot, 'cache')
const cacheFile = path.join(tempCacheDir, 'ecosystem-impact-deps.json')

type ImpactMockMode =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | {
      kind: 'lists'
      lists: {
        npmHighImpact?: unknown
        npmTopDependents?: unknown
        npmTopDownloads?: unknown
      }
    }

let impactImportCounter = 0

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/measure-ecosystem-impact.mts',
      )
    ) {
      if (specifier === './paths.mts') {
        return {
          shortCircuit: true,
          url: `data:text/javascript,${encodeURIComponent(
            `export const VOWEN_CACHE_DIR = ${JSON.stringify(tempCacheDir)}\n`,
          )}`,
        }
      }
      if (specifier === 'npm-high-impact') {
        impactImportCounter += 1
        const mode = globals[IMPACT_MOCK_SYMBOL] as ImpactMockMode | undefined
        if (!mode || mode.kind === 'missing') {
          return {
            shortCircuit: true,
            url: `data:text/javascript,${encodeURIComponent(
              `throw new Error('missing npm-high-impact')\n// ${impactImportCounter}`,
            )}`,
          }
        }
        const source =
          mode.kind === 'invalid'
            ? `export const npmHighImpact = 'not-an-array'\n// ${impactImportCounter}`
            : `export const npmHighImpact = ${JSON.stringify(mode.lists.npmHighImpact ?? [])}\n` +
              `export const npmTopDependents = ${JSON.stringify(mode.lists.npmTopDependents ?? [])}\n` +
              `export const npmTopDownloads = ${JSON.stringify(mode.lists.npmTopDownloads ?? [])}\n` +
              `// ${impactImportCounter}`
        return {
          shortCircuit: true,
          url: `data:text/javascript,${encodeURIComponent(source)}`,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[IMPACT_MOCK_SYMBOL]
  rmSync(tempRoot, { recursive: true, force: true })
})

const {
  IMPACT_LISTS,
  createRegistryResolver,
  formatImpactReport,
  impactHelpText,
  loadImpactList,
  main,
  parseImpactArgs,
  parseNameList,
  rankByImpactList,
  readDependencyCache,
  resolveDependencyClosure,
  summarizeNames,
  toPositiveInt,
  writeDependencyCache,
} = await import('../../../.vowen/scripts/measure-ecosystem-impact.mts')

const scriptPath = fileURLToPath(
  new URL(
    '../../../.vowen/scripts/measure-ecosystem-impact.mts',
    import.meta.url,
  ),
)

function setImpactMock(mode: ImpactMockMode | undefined): () => void {
  const previous = globals[IMPACT_MOCK_SYMBOL]
  if (mode === undefined) {
    delete globals[IMPACT_MOCK_SYMBOL]
  } else {
    globals[IMPACT_MOCK_SYMBOL] = mode
  }
  return () => {
    if (previous === undefined) {
      delete globals[IMPACT_MOCK_SYMBOL]
    } else {
      globals[IMPACT_MOCK_SYMBOL] = previous
    }
  }
}

test('IMPACT_LISTS and impactHelpText describe supported lists and options', () => {
  assert.deepEqual(IMPACT_LISTS, [
    'high-impact',
    'top-dependents',
    'top-downloads',
  ])
  const help = impactHelpText()
  assert.match(help, /measure-ecosystem-impact/)
  assert.match(help, /--targets <list>/)
  assert.match(help, /SURVIVING GATEWAYS/)
  assert.match(help, /ROOT SET/)
})

test('parseNameList splits comma-separated and repeated values and deduplicates', () => {
  assert.deepEqual(parseNameList(undefined), [])
  assert.deepEqual(parseNameList(' , a , b , a , '), ['a', 'b'])
  assert.deepEqual(parseNameList(['a, b', 'b, c', '', '  ']), ['a', 'b', 'c'])
})

test('toPositiveInt parses positive integers and falls back otherwise', () => {
  assert.equal(toPositiveInt('42', 10), 42)
  assert.equal(toPositiveInt(7, 10), 7)
  assert.equal(toPositiveInt('0', 10), 10)
  assert.equal(toPositiveInt('-3', 10), 10)
  assert.equal(toPositiveInt('abc', 10), 10)
  assert.equal(toPositiveInt(undefined, 10), 10)
  assert.equal(toPositiveInt('', 10), 10)
})

test('parseImpactArgs parses defaults, flags, and falls back on invalid root-list', () => {
  assert.deepEqual(parseImpactArgs([]), {
    gateways: 10,
    json: false,
    maxDepth: 12,
    offline: false,
    overridden: [],
    rootCount: 250,
    rootList: 'high-impact',
    roots: [],
    targets: [],
  })

  assert.deepEqual(
    parseImpactArgs([
      '--targets',
      'a,b',
      '--targets',
      'c',
      '--overridden',
      'd,e',
      '--roots',
      'r1,r2',
      '--root-count',
      '15',
      '--root-list',
      'top-dependents',
      '--max-depth',
      '4',
      '--gateways',
      '3',
      '--offline',
      '--json',
    ]),
    {
      gateways: 3,
      json: true,
      maxDepth: 4,
      offline: true,
      overridden: ['d', 'e'],
      rootCount: 15,
      rootList: 'top-dependents',
      roots: ['r1', 'r2'],
      targets: ['a', 'b', 'c'],
    },
  )

  const invalidList = parseImpactArgs([
    '--root-list',
    'unknown-list',
    '--root-count',
    '0',
  ])
  assert.equal(invalidList.rootList, 'high-impact')
  assert.equal(invalidList.rootCount, 250)
})

test('resolveDependencyClosure walks breadth-first, handles cycles/diamonds, and reports truncation', async () => {
  const edges = new Map<string, string[]>([
    ['r1', ['a', 'b']],
    ['r2', ['b', 'c']],
    ['a', ['c', 'r1']],
    ['b', ['d']],
    ['c', []],
    ['d', ['e']],
    ['e', []],
  ])
  const calls: string[] = []
  const resolve = async (name: string): Promise<string[]> => {
    calls.push(name)
    return edges.get(name) ?? []
  }

  const empty = await resolveDependencyClosure([], resolve)
  assert.equal(empty.graph.size, 0)
  assert.deepEqual(empty.truncated, [])

  const full = await resolveDependencyClosure(['r1', 'r2', 'r1'], resolve)
  assert.deepEqual(full.truncated, [])
  assert.deepEqual(full.graph.get('r1'), ['a', 'b'])
  assert.deepEqual(full.graph.get('d'), ['e'])
  assert.deepEqual(full.graph.get('e'), [])
  assert.equal(calls.length, 7)

  const limited = await resolveDependencyClosure(['r1', 'r2'], resolve, {
    maxDepth: 2,
  })
  assert.deepEqual(limited.truncated, ['d'])
  assert.deepEqual(limited.graph.get('d'), [])
})

test('createRegistryResolver serves cache hits, fails loud offline, and fetches/retries cleanly', async t => {
  t.after(() => {
    mock.restoreAll()
  })

  const cache = new Map<string, string[]>([['cached-pkg', ['dep-a']]])
  const offlineResolver = createRegistryResolver({ cache, offline: true })
  assert.deepEqual(await offlineResolver('cached-pkg'), ['dep-a'])

  await assert.rejects(
    () => offlineResolver('missing-pkg'),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /not in the dependency cache/)
      assert.match(err.message, /--offline/)
      return true
    },
  )

  const requestedUrls: string[] = []
  const sleptMs: number[] = []
  let attempts = 0

  const fetchMock = (async (input: string | URL | Request) => {
    const url = String(input)
    requestedUrls.push(url)
    if (url.includes('/@scope%2Fpkg/latest')) {
      return new Response(
        JSON.stringify({ dependencies: { z: '1.0.0', a: '2.0.0' } }),
        { status: 200 },
      )
    }
    if (url.includes('/no-deps/latest')) {
      return new Response(JSON.stringify({}), { status: 200 })
    }
    if (url.includes('/gone-pkg/latest')) {
      return new Response('Not Found', { status: 404 })
    }
    if (url.includes('/server-err/latest')) {
      return new Response('Error', { status: 500 })
    }
    if (url.includes('/flaky-429/latest')) {
      attempts += 1
      if (attempts < 3) {
        return new Response('Slow down', { status: 429 })
      }
      return new Response(JSON.stringify({ dependencies: { ok: '1.0.0' } }), {
        status: 200,
      })
    }
    return new Response('Always limited', { status: 429 })
  }) as typeof fetch

  const resolver = createRegistryResolver({
    cache,
    fetchImpl: fetchMock,
    retries: 2,
    sleepImpl: async ms => {
      sleptMs.push(ms)
    },
  })

  assert.deepEqual(await resolver('@scope/pkg'), ['a', 'z'])
  assert.deepEqual(cache.get('@scope/pkg'), ['a', 'z'])
  assert.ok(
    requestedUrls.some(
      url => url === 'https://registry.npmjs.org/@scope%2Fpkg/latest',
    ),
  )

  assert.deepEqual(await resolver('no-deps'), [])
  assert.deepEqual(await resolver('gone-pkg'), [])
  assert.deepEqual(cache.get('gone-pkg'), [])

  await assert.rejects(
    () => resolver('server-err'),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /HTTP 500/)
      return true
    },
  )

  assert.deepEqual(await resolver('flaky-429'), ['ok'])
  assert.deepEqual(sleptMs, [500, 1000])

  await assert.rejects(
    () => resolver('always-429'),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /rate-limited 'always-429' past every retry/)
      return true
    },
  )

  mock.method(globalThis, 'fetch', async () => {
    return new Response(JSON.stringify({ dependencies: { m: '1.0.0' } }), {
      status: 200,
    })
  })
  const defaultResolver = createRegistryResolver()
  assert.deepEqual(await defaultResolver('default-pkg'), ['m'])
})

test('readDependencyCache and writeDependencyCache persist sorted JSON and tolerate corrupt/missing files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-impact-cache-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const missingPath = path.join(dir, 'absent.json')
  assert.deepEqual(await readDependencyCache(missingPath), new Map())

  const corruptPath = path.join(dir, 'corrupt.json')
  writeFileSync(corruptPath, '{not valid json')
  assert.deepEqual(await readDependencyCache(corruptPath), new Map())

  const nestedPath = path.join(dir, 'nested', 'cache.json')
  const cache = new Map<string, string[]>([
    ['b', ['x']],
    ['a', ['y']],
  ])
  await writeDependencyCache(nestedPath, cache)

  const raw = readFileSync(nestedPath, 'utf8')
  assert.equal(raw, '{\n  "a": [\n    "y"\n  ],\n  "b": [\n    "x"\n  ]\n}\n')
  assert.deepEqual(
    await readDependencyCache(nestedPath),
    new Map([
      ['a', ['y']],
      ['b', ['x']],
    ]),
  )
})

test('rankByImpactList maps 1-based first occurrences and leaves absent names undefined', () => {
  const ranks = rankByImpactList(
    ['alpha', 'beta', 'alpha', 'gamma'],
    ['gamma', 'alpha', 'missing'],
  )
  assert.equal(ranks.get('gamma'), 4)
  assert.equal(ranks.get('alpha'), 1)
  assert.equal(ranks.get('missing'), undefined)
})

test('loadImpactList loads all three lists and reports missing module or missing export', async t => {
  const restoreMissing = setImpactMock({ kind: 'missing' })
  t.after(restoreMissing)

  await assert.rejects(
    () => loadImpactList('high-impact'),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /ranking list is not installed/)
      return true
    },
  )

  const restoreInvalid = setImpactMock({ kind: 'invalid' })
  t.after(restoreInvalid)
  await assert.rejects(
    () => loadImpactList('high-impact'),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /has no 'npmHighImpact' list/)
      return true
    },
  )

  const restoreLists = setImpactMock({
    kind: 'lists',
    lists: {
      npmHighImpact: ['p1', 'p2'],
      npmTopDependents: ['d1'],
      npmTopDownloads: ['w1'],
    },
  })
  t.after(restoreLists)

  assert.deepEqual(await loadImpactList('high-impact'), ['p1', 'p2'])
  assert.deepEqual(await loadImpactList('top-dependents'), ['d1'])
  assert.deepEqual(await loadImpactList('top-downloads'), ['w1'])
})

test('summarizeNames and formatImpactReport render empty, bounded, gateway, root-self, and clique cases', () => {
  assert.equal(summarizeNames([]), '(none)')
  assert.equal(summarizeNames(['a', 'b', 'c']), 'a, b, c')
  assert.equal(
    summarizeNames(['a', 'b', 'c', 'd', 'e', 'f']),
    'a, b, c, d, e, f',
  )
  assert.equal(
    summarizeNames(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']),
    'a, b, c, d, e, f, +2 more',
  )

  const noCliquesReport = formatImpactReport({
    cliques: [],
    overridden: [],
    reachableAfter: 3,
    reachableBefore: 5,
    roots: ['r1'],
    targets: [
      {
        after: 0,
        before: 1,
        cutFraction: 1,
        inSurvivingClique: false,
        survivingGateways: [],
        target: 'removed-pkg',
      },
      {
        after: 1,
        before: 1,
        cutFraction: 0,
        inSurvivingClique: false,
        survivingGateways: [],
        target: 'root-self-pkg',
      },
    ],
  })
  assert.match(noCliquesReport, /Overridden \(0\): \(none\)/)
  assert.match(
    noCliquesReport,
    /removed-pkg \(unranked\): 1 → 0 reaching roots, cut 100%/,
  )
  assert.match(
    noCliquesReport,
    /surviving gateways: none — the target left the tree\./,
  )
  assert.match(
    noCliquesReport,
    /surviving gateways: none — nothing live depends on it, yet 1 root\(s\) still reach it, so it is itself in the root set\./,
  )
  assert.match(noCliquesReport, /No surviving cliques among the targets\./)

  const cliquesReport = formatImpactReport(
    {
      cliques: [['t1', 't2']],
      overridden: ['ov1'],
      reachableAfter: 4,
      reachableBefore: 4,
      roots: ['r1', 'r2'],
      targets: [
        {
          after: 2,
          before: 2,
          cutFraction: 0,
          inSurvivingClique: true,
          survivingGateways: [{ gateway: 'gw-pkg', reachingRoots: 2 }],
          target: 't1',
        },
      ],
    },
    { ranks: new Map([['t1', 3]]) },
  )
  assert.match(cliquesReport, /t1 \(rank #3\): 2 → 2 reaching roots, cut 0%/)
  assert.match(cliquesReport, /surviving gateways:\n {4}gw-pkg \(2 roots\)/)
  assert.match(
    cliquesReport,
    /CLIQUE: this target is inside a surviving dependency cycle/,
  )
  assert.match(
    cliquesReport,
    /Surviving cliques among the targets:\n {2}\{ t1, t2 \}/,
  )
})

test('main fails with exitCode 1 when --targets is missing', async t => {
  const logger = getDefaultLogger()
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  const failMessages: string[] = []

  mock.method(logger, 'fail', (msg: unknown) => {
    failMessages.push(String(msg))
    return logger
  })
  t.after(() => {
    mock.restoreAll()
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  process.argv = ['node', scriptPath]
  process.exitCode = 0
  await main()

  assert.equal(process.exitCode, 1)
  assert.match(failMessages.join('\n'), /no targets to measure/)
})

test('main runs offline with explicit roots, warns on truncation, and outputs JSON', async t => {
  rmSync(tempCacheDir, { recursive: true, force: true })
  await writeDependencyCache(
    cacheFile,
    new Map([
      ['root-a', ['mid-b']],
      ['mid-b', ['target-c']],
      ['target-c', []],
    ]),
  )

  const logger = getDefaultLogger()
  const prevArgv = process.argv
  const logs: string[] = []
  const warns: string[] = []

  mock.method(logger, 'log', (msg: unknown) => {
    logs.push(String(msg))
    return logger
  })
  mock.method(logger, 'warn', (msg: unknown) => {
    warns.push(String(msg))
    return logger
  })
  t.after(() => {
    mock.restoreAll()
    process.argv = prevArgv
    rmSync(tempCacheDir, { recursive: true, force: true })
  })

  process.argv = [
    'node',
    scriptPath,
    '--targets',
    'target-c',
    '--roots',
    'root-a',
    '--max-depth',
    '1',
    '--offline',
    '--json',
  ]
  await main()

  assert.equal(warns.length, 1)
  assert.match(warns[0]!, /closure truncated at depth 1/)
  const parsed = JSON.parse(logs.join('\n')) as {
    roots: string[]
    targets: Array<{ target: string }>
  }
  assert.deepEqual(parsed.roots, ['root-a'])
  assert.equal(parsed.targets[0]?.target, 'target-c')
})

test('main loads npm-high-impact roots, fetches with mocked fetch, and prints table report', async t => {
  rmSync(tempCacheDir, { recursive: true, force: true })
  const restoreImpact = setImpactMock({
    kind: 'lists',
    lists: { npmHighImpact: ['root-pkg', 'target-pkg'] },
  })
  const logger = getDefaultLogger()
  const prevArgv = process.argv
  const logs: string[] = []

  mock.method(logger, 'log', (msg: unknown) => {
    logs.push(String(msg))
    return logger
  })
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.endsWith('/root-pkg/latest')) {
      return new Response(
        JSON.stringify({ dependencies: { 'target-pkg': '1.0.0' } }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({ dependencies: {} }), { status: 200 })
  })
  t.after(() => {
    restoreImpact()
    mock.restoreAll()
    process.argv = prevArgv
    rmSync(tempCacheDir, { recursive: true, force: true })
  })

  process.argv = [
    'node',
    scriptPath,
    '--targets',
    'target-pkg',
    '--root-count',
    '1',
  ]
  await main()

  const output = logs.join('\n')
  assert.match(output, /Root set \(2\): root-pkg, target-pkg/)
  assert.match(output, /target-pkg \(rank #2\): 2 → 2 reaching roots, cut 0%/)
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-impact-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /measure-ecosystem-impact/)

  const cliCacheDir = path.join(dir, 'cache')
  const cliCacheFile = path.join(cliCacheDir, 'ecosystem-impact-deps.json')
  // Populate temp cache directly so --offline avoids any network call.
  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `export const VOWEN_CACHE_DIR = ${JSON.stringify(cliCacheDir)}\n`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { mkdirSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
mkdirSync(${JSON.stringify(cliCacheDir)}, { recursive: true })
writeFileSync(${JSON.stringify(cliCacheFile)}, ${JSON.stringify(
      JSON.stringify({ 'app-root': ['leaf-pkg'], 'leaf-pkg': [] }),
    )})
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/measure-ecosystem-impact.mts') &&
      specifier === './paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(pathsMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--targets',
      'leaf-pkg',
      '--roots',
      'app-root',
      '--offline',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  const report = JSON.parse(cliRes.stdout) as {
    reachableBefore: number
    targets: Array<{ before: number; target: string }>
  }
  assert.equal(report.reachableBefore, 2)
  assert.equal(report.targets[0]?.target, 'leaf-pkg')
  assert.equal(report.targets[0]?.before, 1)
})

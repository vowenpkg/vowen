// Archived reference contracts only; the fixture does not establish SDK compatibility.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [tool, effects, scenario] = process.argv.slice(2)
assert.ok(tool && effects && scenario)
const reference = await import(
  pathToFileURL(path.join(tool, 'src/disambiguate.mts')).href
)
const drain = await import(
  pathToFileURL(path.join(tool, 'src/ai-disambiguate-pass.mts')).href
)
const callLog = process.env.VOWEN_PRIM_REFERENCE_CALL_LOG!
const importLog = process.env.VOWEN_PRIM_REFERENCE_IMPORT_LOG!

function target(name: string) {
  const directory = path.join(effects, name)
  mkdirSync(directory, { recursive: true })
  return directory
}
function options(targetRoot: string) {
  return {
    aiEnabled: true,
    column: 4,
    filePath: 'src/example.mts',
    line: 2,
    methodName: 'test',
    receiverName: 're',
    snippet: 'export function check(re, value) { return re.test(value) }',
    targetRoot,
  }
}
function calls() {
  return existsSync(callLog)
    ? readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
    : []
}
function emptyCache() {
  return { schema: 1, entries: {} }
}

function contracts() {
  assert.equal(
    reference.computeKey('test', 're', 're.test(value)'),
    '023a1eba3bceb6fc794601111980e6d343361e2df3488deebd69d734a95a1fef',
  )
  assert.equal(
    new Set([
      reference.computeKey('test', 're', 're.test(value)'),
      reference.computeKey('exec', 're', 're.test(value)'),
      reference.computeKey('test', 'other', 're.test(value)'),
      reference.computeKey('test', 're', 're.test(other)'),
    ]).size,
    4,
  )
  const prompt = reference.buildPrompt({
    candidates: ['RegExp', 'Date'],
    column: 7,
    filePath: 'src/fixture.mts',
    hint: 'Fixture custom objects also define test.',
    line: 9,
    methodName: 'test',
    receiverName: 'custom',
    snippet: 'custom.test(value)',
  })
  for (const value of [
    'file: src/fixture.mts',
    'line: 9',
    'column: 7',
    'custom.test(value)',
    'RegExp / Date',
    'Fixture custom objects also define test.',
    '"Other"',
    '"Unsure"',
  ]) {
    assert.ok(prompt.includes(value), value)
  }
  assert.equal(
    reference.buildSnippet('a\nb\nc\nd\ne', [0, 2, 4, 6, 8], 3, 1),
    'b\nc\nd',
  )
  assert.equal(reference.buildSnippet('only', [0], 1), 'only')
  assert.equal(reference.buildSnippet('without table', [], 1), 'without table')
  const sparse = [0, 2]
  sparse.length = 12
  assert.equal(reference.buildSnippet('a\nb\nc\n', sparse, 1), 'a\nb\nc')
  const candidates = ['RegExp']
  assert.deepEqual(
    reference.parseResponse(
      'intro\nVERDICT: RegExp\nREASON: fixture literal.\nend',
      candidates,
    ),
    { type: 'RegExp', reason: 'fixture literal.' },
  )
  assert.deepEqual(reference.parseResponse('VERDICT: RegExp', candidates), {
    type: 'RegExp',
    reason: '(no reason supplied)',
  })
  for (const verdict of ['Other', 'Unsure']) {
    assert.deepEqual(
      reference.parseResponse(
        `VERDICT: ${verdict}\nREASON: declined.`,
        candidates,
      ),
      { type: undefined, reason: 'declined.' },
    )
  }
  assert.deepEqual(reference.parseResponse('no verdict', candidates), {
    type: undefined,
    reason: 'no-verdict-line',
  })
  const rejected = reference.parseResponse(
    'VERDICT: Promise\nREASON: wrong candidate.',
    candidates,
  )
  assert.equal(rejected.type, undefined)
  assert.ok(rejected.reason.includes('unexpected verdict "Promise"'))
  const root = target('cache-contracts')
  assert.equal(
    reference.cachePath(root),
    path.join(root, '.prim-cache', 'disambiguate.json'),
  )
  assert.deepEqual(reference.loadCache(root), emptyCache())
  const entry = { type: 'RegExp', reason: 'fixture literal.', timestamp: 123 }
  reference.saveCache(root, { schema: 1, entries: { example: entry } })
  assert.deepEqual(reference.loadCache(root), {
    schema: 1,
    entries: { example: entry },
  })
  for (const bytes of [
    '{broken',
    'null',
    '{"schema":0,"entries":{"old":true}}',
  ]) {
    writeFileSync(reference.cachePath(root), bytes)
    assert.deepEqual(reference.loadCache(root), emptyCache())
    assert.equal(readFileSync(reference.cachePath(root), 'utf8'), bytes)
  }
  const unreadable = target('cache-read-error')
  mkdirSync(reference.cachePath(unreadable), { recursive: true })
  assert.deepEqual(reference.loadCache(unreadable), emptyCache())
  assert.equal(existsSync(importLog), false)

  // Static resolution + sub-floor resolution contracts.
  assert.equal(
    reference.resolveReceiverStatically({
      candidates: ['RegExp'],
      methodName: 'test',
      receiverName: '',
      snippet: 're.test(v)',
    }),
    undefined,
  )
  assert.equal(
    reference.resolveReceiverStatically({
      candidates: ['RegExp'],
      methodName: 'test',
      receiverName: 're',
      snippet: 'const re: RegExp = get(); re.test(v)',
    })?.type,
    'RegExp',
  )
  assert.equal(
    reference.resolveReceiverStatically({
      candidates: ['RegExp'],
      methodName: 'test',
      receiverName: 're',
      snippet: 'const re = /abc/; re.test(v)',
    })?.type,
    'RegExp',
  )
  assert.equal(
    reference.resolveReceiverStatically({
      candidates: ['RegExp'],
      methodName: 'test',
      receiverName: 'range',
      snippet: "const range = new Range('^1.0.0'); range.test(v)",
    })?.type,
    undefined,
  )
  assert.equal(
    reference.resolveReceiverStatically({
      candidates: ['Promise'],
      methodName: 'then',
      receiverName: 'p',
      snippet: 'function f(p: Promise<number>) { return p.then(fn) }',
    })?.type,
    'Promise',
  )
  assert.equal(
    reference.resolveReceiverStatically({
      candidates: ['Promise'],
      methodName: 'then',
      receiverName: 'p',
      snippet: 'const p = Promise.resolve(1); p.then(fn)',
    })?.type,
    'Promise',
  )
}

async function shortCircuits() {
  const root = target('short-circuits')
  assert.deepEqual(
    await reference.disambiguateReceiver({
      ...options(root),
      methodName: 'getTime',
    }),
    {
      type: undefined,
      source: 'static',
      reason: 'method-not-in-ambiguous-table',
    },
  )
  assert.deepEqual(
    await reference.disambiguateReceiver({
      ...options(root),
      aiEnabled: false,
    }),
    { type: undefined, source: 'static', reason: 'ai-defer-not-enabled' },
  )
  delete process.env.ANTHROPIC_API_KEY
  assert.deepEqual(await reference.disambiguateReceiver(options(root)), {
    type: undefined,
    source: 'static',
    reason: 'ANTHROPIC_API_KEY not set',
  })
  process.env.ANTHROPIC_API_KEY = 'vowen-reference-dummy'
  const input = options(root)
  const key = createHash('sha256')
    .update('v1\ntest\nre\n' + input.snippet)
    .digest('hex')
  reference.saveCache(root, {
    schema: 1,
    entries: {
      [key]: { type: 'RegExp', reason: 'fixture cached verdict', timestamp: 1 },
    },
  })
  assert.deepEqual(await reference.disambiguateReceiver(input), {
    type: 'RegExp',
    source: 'cache',
    reason: 'fixture cached verdict',
  })
  // Static resolution short-circuits before SDK load.
  assert.equal(
    (
      await reference.disambiguateReceiver({
        ...options(root),
        snippet: 'const re = /x/; re.test(value)',
      })
    ).source,
    'static',
  )
  // Sub-floor judge short-circuits before SDK load and persists to cache.
  const subFloorRoot = target('sub-floor-short-circuit')
  const sfVerdict = await reference.disambiguateReceiver({
    ...options(subFloorRoot),
    subFloorJudge: async () => 'VERDICT: RegExp\nREASON: judged locally.',
  })
  assert.deepEqual(sfVerdict, {
    type: 'RegExp',
    source: 'sub-floor',
    reason: 'judged locally.',
  })
  assert.equal(
    await reference.trySubFloorDisambiguate({
      candidates: ['RegExp'],
      prompt: 'test',
      subFloorJudge: async () => 'no verdict here',
      targetRoot: subFloorRoot,
    }),
    undefined,
  )
  assert.equal(
    await reference.trySubFloorDisambiguate({
      candidates: ['RegExp'],
      prompt: 'test',
      subFloorJudge: async () => {
        throw new Error('offline')
      },
      targetRoot: subFloorRoot,
    }),
    undefined,
  )
  // Exercise JEV_BIN and AIAH_BIN local CLI sub-floor runners cleanly.
  const fakeJev = path.join(subFloorRoot, 'fake-jev.sh')
  writeFileSync(
    fakeJev,
    '#!/bin/sh\nprintf "VERDICT: RegExp\\nREASON: jev local.\\n"\n',
  )
  chmodSync(fakeJev, 0o755)
  const fakeAiah = path.join(subFloorRoot, 'fake-aiah.sh')
  writeFileSync(
    fakeAiah,
    '#!/bin/sh\nprintf "VERDICT: RegExp\\nREASON: aiah local.\\n"\n',
  )
  chmodSync(fakeAiah, 0o755)
  process.env.JEV_BIN = fakeJev
  assert.equal(
    (
      await reference.trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        targetRoot: subFloorRoot,
      })
    )?.type,
    'RegExp',
  )
  delete process.env.JEV_BIN
  process.env.AIAH_BIN = fakeAiah
  assert.equal(
    (
      await reference.trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        targetRoot: subFloorRoot,
      })
    )?.type,
    'RegExp',
  )
  delete process.env.AIAH_BIN
  assert.equal(existsSync(importLog), false)
  assert.deepEqual(calls(), [])
}

async function providerResponse() {
  const root = target('provider-response')
  assert.equal(typeof (await reference.loadSdk()), 'function')
  const started = Date.now()
  const verdict = await reference.disambiguateReceiver(options(root))
  const mode = process.env.VOWEN_PRIM_REFERENCE_MODE
  if (mode === 'mixed') {
    assert.deepEqual(verdict, {
      type: 'RegExp',
      source: 'ai',
      reason: 'fixture literal.',
    })
  } else {
    assert.equal(verdict.type, undefined)
    assert.equal(verdict.source, 'ai')
    const reasons = {
      other: 'fixture custom receiver.',
      unsure: 'fixture has no type evidence.',
      empty: 'no-verdict-line',
    }
    if (mode === 'rejected') {
      assert.ok(verdict.reason.includes('unexpected verdict "Promise"'))
    } else {
      assert.equal(verdict.reason, reasons[mode])
    }
  }
  const queries = calls()
  assert.equal(queries.length, 1)
  const argument = queries[0]
  assert.deepEqual(argument.options.tools, ['Read', 'Grep', 'Glob'])
  assert.deepEqual(argument.options.allowedTools, ['Read', 'Grep', 'Glob'])
  assert.deepEqual(argument.options.disallowedTools, [
    'Agent',
    'Bash',
    'Edit',
    'NotebookEdit',
    'Task',
    'WebFetch',
    'WebSearch',
    'Write',
  ])
  assert.equal(argument.options.model, 'claude-haiku-4-5')
  assert.equal(argument.options.effort, 'low')
  assert.equal(argument.options.permissionMode, 'dontAsk')
  assert.equal(argument.options.cwd, root)
  assert.notEqual(argument.options.allowDangerouslySkipPermissions, true)
  assert.ok(argument.prompt.includes(options(root).snippet))
  assert.ok(argument.prompt.includes('line: 2'))
  assert.ok(argument.prompt.includes('column: 4'))
  const persisted = Object.values(reference.loadCache(root).entries) as Array<{
    type?: string
    reason: string
    timestamp: number
  }>
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].type, verdict.type)
  assert.equal(persisted[0].reason, verdict.reason)
  assert.ok(
    persisted[0].timestamp >= started && persisted[0].timestamp <= Date.now(),
  )
  assert.deepEqual(await reference.disambiguateReceiver(options(root)), {
    ...verdict,
    source: 'cache',
  })
  assert.equal(calls().length, 1)
  assert.equal(readFileSync(importLog, 'utf8'), 'imported\n')
}

async function providerFailure() {
  const root = target('provider-failure')
  const messages = {
    'sync-error': 'fixture query failed',
    'primitive-error': 'fixture primitive failure',
    'stream-error': 'fixture stream failed',
    'provider-timeout': 'fixture provider timeout',
  }
  const verdict = await reference.disambiguateReceiver(options(root))
  assert.deepEqual(verdict, {
    type: undefined,
    source: 'static',
    reason:
      'sdk-call-failed: ' + messages[process.env.VOWEN_PRIM_REFERENCE_MODE],
  })
  assert.equal(existsSync(reference.cachePath(root)), false)
  assert.equal(calls().length, 1)
  // A TimeoutError is caught as a provider failure; there is no enforced deadline.
}

async function loadFailure() {
  const root = target('load-failure')
  const mode = process.env.VOWEN_PRIM_REFERENCE_MODE
  await assert.rejects(
    reference.loadSdk(),
    mode === 'bad-export'
      ? /does not export `query`/
      : /fixture SDK import failed/,
  )
  const verdict = await reference.disambiguateReceiver(options(root))
  assert.equal(verdict.type, undefined)
  assert.equal(verdict.source, 'static')
  assert.ok(verdict.reason.startsWith('sdk-load-failed: '))
  assert.equal(existsSync(reference.cachePath(root)), false)
  assert.deepEqual(calls(), [])
}

async function writeFailures() {
  const mkdirFailure = target('mkdir-failure')
  writeFileSync(path.join(mkdirFailure, '.prim-cache'), 'keep this file')
  assert.throws(
    () => reference.saveCache(mkdirFailure, emptyCache()),
    error => ['EEXIST', 'ENOTDIR'].includes(error.code),
  )
  assert.equal(
    readFileSync(path.join(mkdirFailure, '.prim-cache'), 'utf8'),
    'keep this file',
  )
  const writeFailure = target('write-failure')
  mkdirSync(reference.cachePath(writeFailure), { recursive: true })
  assert.throws(
    () => reference.saveCache(writeFailure, emptyCache()),
    error => error.code === 'EISDIR',
  )
  await assert.rejects(
    reference.disambiguateReceiver(options(writeFailure)),
    error => error.code === 'EISDIR',
  )
  assert.deepEqual(reference.loadCache(writeFailure), emptyCache())
  assert.equal(calls().length, 1)
}

function site(source: string, argument = 'input') {
  const start = source.indexOf('re.test')
  const first = source.indexOf(argument + ')', start)
  return {
    calleeStart: start,
    calleeEnd: start + 're.test'.length,
    objectStart: start,
    objectEnd: start + 2,
    firstArgStart: first,
    lastArgEnd: first < 0 ? start + 're.test('.length : first + argument.length,
    offset: start,
    methodName: 'test',
    receiverName: 're',
  }
}
async function drainCase(
  name: string,
  source: string,
  settings: {
    isTsFile?: boolean
    nullable?: Set<string>
    exported?: Set<string>
    localName?: (name: string) => string
    cachedType?: string
    methodName?: string
    empty?: boolean
  } = {},
) {
  const root = target(name)
  const pending = site(source)
  if (settings.methodName) {
    pending.methodName = settings.methodName
  }
  if (settings.cachedType) {
    const key = createHash('sha256')
      .update('v1\ntest\nre\n' + source)
      .digest('hex')
    reference.saveCache(root, {
      schema: 1,
      entries: {
        [key]: {
          type: settings.cachedType,
          reason: 'fixture incompatible cached type',
          timestamp: 1,
        },
      },
    })
  }
  const rewrites: Array<{ start: number; end: number; replacement: string }> =
    []
  const usedPrimordials = new Set<string>()
  const result = await drain.drainPendingAmbiguous({
    src: source,
    relPath: 'src/drain.mts',
    targetRoot: root,
    pendingAmbiguous: settings.empty ? [] : [pending],
    exported: settings.exported ?? new Set(['RegExpPrototypeTest']),
    isTsFile: settings.isTsFile ?? false,
    nullable: settings.nullable,
    localName: settings.localName ?? (primordial => primordial),
    rewrites,
    usedPrimordials,
  })
  return { root, result, rewrites, usedPrimordials }
}

async function drainTransforms() {
  const source =
    "function run(re, input) {\n  return re.test(input)\n}\nexport const value = run(/x/, 'x')"
  const first = await drainCase('drain-arguments', source)
  assert.deepEqual(first.result, { skipped: 0 })
  assert.deepEqual([...first.usedPrimordials], ['RegExpPrototypeTest'])
  assert.equal(first.rewrites.length, 1)
  assert.equal(first.rewrites[0].replacement, 'RegExpPrototypeTest(re, input)')
  const query = calls()[0]
  assert.ok(query.prompt.includes('line: 2'))
  assert.ok(query.prompt.includes('column: 10'))
  const noArguments =
    'function run(re) { return re.test() }\nexport const value = run(/undefined/)'
  const second = await drainCase('drain-no-arguments', noArguments)
  assert.equal(second.rewrites[0].replacement, 'RegExpPrototypeTest(re)')
  const typed = await drainCase('drain-typed', source, {
    isTsFile: true,
    nullable: new Set(['RegExpPrototypeTest']),
    localName: name => 'Local' + name,
  })
  assert.equal(
    typed.rewrites[0].replacement,
    'LocalRegExpPrototypeTest!(re, input)',
  )
  const nonNullable = await drainCase('drain-typed-nonnullable', source, {
    isTsFile: true,
    nullable: new Set(),
  })
  assert.equal(
    nonNullable.rewrites[0].replacement,
    'RegExpPrototypeTest(re, input)',
  )
  for (const [index, original, applied] of [
    [0, source, first],
    [1, noArguments, second],
    [2, source, typed],
    [3, source, nonNullable],
  ] as const) {
    const rewrite = applied.rewrites[0]
    const output =
      original.slice(0, rewrite.start) +
      rewrite.replacement +
      original.slice(rewrite.end)
    const file = path.join(applied.root, `output-${index}.mts`)
    writeFileSync(
      file,
      'const RegExpPrototypeTest = Function.prototype.call.bind(RegExp.prototype.test); const LocalRegExpPrototypeTest = RegExpPrototypeTest;\n' +
        output,
    )
    assert.equal((await import(pathToFileURL(file).href)).value, true)
  }
  const unsupported = await drainCase('drain-unexported', source, {
    exported: new Set(),
  })
  assert.deepEqual(unsupported.rewrites, [])
  assert.equal(unsupported.usedPrimordials.size, 0)
  const invalid = await drainCase(
    'drain-no-close',
    'function run(re, input) { return re.test(input }',
  )
  assert.deepEqual(invalid.rewrites, [])
  const incompatible = await drainCase(
    'drain-incompatible-cache',
    'function run(re, input) { return re.test(input) }',
    { cachedType: 'Date' },
  )
  assert.deepEqual(incompatible.rewrites, [])
  const before = calls().length
  const unknown = await drainCase('drain-unknown-method', source, {
    methodName: 'trim',
  })
  assert.deepEqual(unknown.result, { skipped: 1 })
  assert.deepEqual(unknown.rewrites, [])
  const empty = await drainCase('drain-empty', source, { empty: true })
  assert.deepEqual(empty.result, { skipped: 0 })
  assert.equal(calls().length, before)
}

async function drainDeclines() {
  const result = await drainCase(
    'drain-declined',
    'function run(re, input) { return re.test(input) }',
  )
  assert.deepEqual(result.result, { skipped: 1 })
  assert.deepEqual(result.rewrites, [])
  assert.equal(result.usedPrimordials.size, 0)
}

const scenarios = {
  contracts,
  'short-circuits': shortCircuits,
  response: providerResponse,
  failure: providerFailure,
  'load-failure': loadFailure,
  'write-failures': writeFailures,
  'drain-transforms': drainTransforms,
  'drain-declines': drainDeclines,
}
assert.ok(scenarios[scenario], 'Unknown archived reference scenario')
await scenarios[scenario]()
console.log(JSON.stringify({ scenario, referenceOnly: true }))

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import {
  observeNativeCoverage,
  startConfiguredObserver,
  writeObserverReport,
} from '../../../scripts/quality/native-observer.mts'

test('native observer starts only when an output directory is configured', () => {
  const directories: string[] = []
  startConfiguredObserver({}, directory => directories.push(directory))
  startConfiguredObserver(
    { VOWEN_NATIVE_OBSERVER_DIR: '/tmp/vowen-observer-test' },
    directory => directories.push(directory),
  )
  assert.deepEqual(directories, ['/tmp/vowen-observer-test'])
})

test('native observer records why V8-native instrumentation is already active', t => {
  const root = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-native-observer-skip-'),
  )
  const previous = process.env.NODE_V8_COVERAGE
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_V8_COVERAGE
    else process.env.NODE_V8_COVERAGE = previous
    rmSync(root, { recursive: true, force: true })
  })
  process.env.NODE_V8_COVERAGE = 'active'
  observeNativeCoverage(root)
  const reportName = readdirSync(root).find(file =>
    file.startsWith('observer-'),
  )
  assert.ok(reportName)
  const report = JSON.parse(readFileSync(path.join(root, reportName), 'utf8'))
  assert.equal(report.skipped, 'native-v8-coverage-active')
  assert.equal(report.schemaVersion, 1)
})

test('native observer auto attaches when its output directory is configured', t => {
  const root = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-native-observer-auto-'),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const observer = new URL(
    '../../../scripts/quality/native-observer.mts',
    import.meta.url,
  ).href
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `import(${JSON.stringify(observer)})`],
    {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        NODE_V8_COVERAGE: '',
        VOWEN_NATIVE_OBSERVER_DIR: root,
      },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  const reportName = readdirSync(root).find(file =>
    file.startsWith('observer-'),
  )
  assert.ok(reportName)
  const report = JSON.parse(readFileSync(path.join(root, reportName), 'utf8'))
  assert.equal(report.schemaVersion, 1)
  assert.deepEqual(report.errors, [])
})

test('native observer subscribes to inspector sources and writes only file-backed coverage at exit', t => {
  const root = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-native-observer-session-'),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  class InspectorFixture extends EventEmitter {
    calls: string[] = []
    disconnected = false
    connect() {}
    disconnect() {
      this.disconnected = true
    }
    post(
      method: string,
      parameters: { scriptId?: string },
      callback: (error: Error | null, result?: unknown) => void,
    ) {
      this.calls.push(method)
      if (
        method === 'Debugger.getScriptSource' &&
        parameters.scriptId === 'broken'
      ) {
        callback(new Error('source is unavailable'))
        return
      }
      if (method === 'Debugger.getScriptSource') {
        callback(null, { scriptSource: 'export const observed = 42' })
        return
      }
      if (method === 'Profiler.takePreciseCoverage') {
        callback(null, {
          timestamp: 23,
          result: [
            { scriptId: 'selected', functions: [] },
            { scriptId: 'broken', functions: [] },
            { scriptId: 'internal', functions: [] },
          ],
        })
        return
      }
      callback(null, {})
    }
  }
  const session = new InspectorFixture()
  let onExit: (() => void) | undefined
  observeNativeCoverage(root, {
    environment: {},
    execArgv: [],
    pid: 9,
    threadId: 2,
    createSession: () => session,
    processState: {
      once: (event: string, listener: () => void) => {
        assert.equal(event, 'exit')
        onExit = listener
      },
      exitCode: undefined,
    },
  })
  session.emit('Debugger.scriptParsed', {
    params: { scriptId: 'internal', url: 'node:internal/fs' },
  })
  session.emit('Debugger.scriptParsed', {
    params: { scriptId: 'selected', url: 'file:///selected.mjs' },
  })
  session.emit('Debugger.scriptParsed', {
    params: { scriptId: 'broken', url: 'file:///broken.mjs' },
  })
  assert.ok(onExit)
  onExit()
  const filename = readdirSync(root).find(file => file.startsWith('observer-'))
  assert.ok(filename)
  const report = JSON.parse(readFileSync(path.join(root, filename), 'utf8'))
  assert.equal(report.pid, 9)
  assert.equal(report.threadId, 2)
  assert.deepEqual(
    report.result.map((entry: { scriptId: string }) => entry.scriptId),
    ['selected'],
  )
  assert.equal(report.sources[0].source, 'export const observed = 42')
  assert.deepEqual(report.errors, [
    {
      scriptId: 'broken',
      url: 'file:///broken.mjs',
      message: 'source is unavailable',
    },
  ])
  assert.ok(session.calls.includes('Profiler.startPreciseCoverage'))
  assert.equal(session.disconnected, true)
})

test('native observer refuses inspector sessions whose replies are asynchronous', t => {
  const root = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-native-observer-async-'),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const session = {
    connect() {},
    disconnect() {},
    on() {},
    post() {},
  }
  assert.throws(
    () =>
      observeNativeCoverage(root, {
        environment: {},
        execArgv: [],
        createSession: () => session,
      }),
    /requires synchronous inspector responses/,
  )
})

test('native observer report filters scripts, preserves captured sources, and disconnects', () => {
  const writes: Array<[string, string]> = []
  let disconnected = false
  const session = {
    disconnect: () => {
      disconnected = true
    },
  }
  const selected = { scriptId: '1', url: 'file:///selected.mjs' }
  const report = {
    timestamp: 17,
    result: [selected, { scriptId: '2', url: 'node:internal' }],
  }
  const sources = new Map([
    ['1', { scriptId: '1', source: 'export const x = 1' }],
  ])
  writeObserverReport({
    session,
    filename: '/tmp/coverage.json',
    metadata: { schemaVersion: 1, pid: 4 },
    sources,
    errors: [],
    postCoverage: (_session: unknown, method: string) => {
      assert.equal(method, 'Profiler.takePreciseCoverage')
      return report
    },
    write: (filename: string, content: string) =>
      writes.push([filename, content]),
  })
  assert.equal(disconnected, true)
  assert.equal(writes[0][0], '/tmp/coverage.json')
  assert.deepEqual(JSON.parse(writes[0][1]), {
    schemaVersion: 1,
    pid: 4,
    timestamp: 17,
    result: [selected],
    sources: [{ scriptId: '1', source: 'export const x = 1' }],
    errors: [],
  })
})

test('native observer report persists inspector failures and marks the process unsuccessful', () => {
  const writes: string[] = []
  let disconnected = false
  const processState = { exitCode: undefined as number | undefined }
  writeObserverReport({
    session: {
      disconnect: () => {
        disconnected = true
      },
    },
    filename: '/tmp/coverage.json',
    metadata: { schemaVersion: 1 },
    sources: new Map(),
    errors: [{ scriptId: '3', message: 'source unavailable' }],
    postCoverage: () => {
      throw new Error('inspector closed')
    },
    write: (_filename: string, content: string) => writes.push(content),
    processState,
  })
  assert.equal(disconnected, true)
  assert.equal(processState.exitCode, 1)
  assert.deepEqual(JSON.parse(writes[0]), {
    schemaVersion: 1,
    errors: [
      { scriptId: '3', message: 'source unavailable' },
      { message: 'inspector closed' },
    ],
  })
})

test('native observer captures loaded file sources and writes coverage on exit', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-observer-'))
  const fixture = path.join(root, 'loaded.mjs')
  writeFileSync(fixture, 'export const observed = () => 42\nobserved()\n')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const observer = new URL(
    '../../../scripts/quality/native-observer.mts',
    import.meta.url,
  ).href
  const observedRun = Boolean(process.env.VOWEN_NATIVE_OBSERVER_DIR)
  const code = observedRun
    ? `await import(${JSON.stringify(pathToFileURL(fixture).href)})`
    : `import { observeNativeCoverage } from ${JSON.stringify(observer)}; observeNativeCoverage(${JSON.stringify(root)}); await import(${JSON.stringify(pathToFileURL(fixture).href)})`
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        NODE_OPTIONS: observedRun ? process.env.NODE_OPTIONS || '' : '',
        NODE_V8_COVERAGE: observedRun ? '' : process.env.NODE_V8_COVERAGE || '',
        VOWEN_NATIVE_OBSERVER_DIR: observedRun ? root : '',
      },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  const files = readdirSync(root).filter(file => file.startsWith('observer-'))
  assert.equal(files.length, 1)
  const report = JSON.parse(readFileSync(path.join(root, files[0]), 'utf8'))
  if (process.env.NODE_V8_COVERAGE && !observedRun) {
    assert.equal(report.skipped, 'native-v8-coverage-active')
  } else {
    assert.deepEqual(report.errors, [])
    assert.ok(
      report.result.some(
        item => item.url === pathToFileURL(realpathSync(fixture)).href,
      ),
    )
    assert.ok(report.sources.some(item => item.source.includes('observed')))
  }
})

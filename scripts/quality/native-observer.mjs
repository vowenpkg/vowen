// Test-only preload. It observes loaded scripts; it never reads, rewrites or
// intercepts the removal of consumer files.
import { Session } from 'node:inspector'
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { threadId } from 'node:worker_threads'

function post(session, method, parameters = {}) {
  let completed = false
  let response
  let failure
  session.post(method, parameters, (error, result) => {
    failure = error
    response = result
    completed = true
  })
  // The local inspector dispatches synchronously. Exit handlers cannot await
  // asynchronous responses, so fail rather than publish incomplete evidence.
  if (!completed) {
    throw new Error(
      'Native coverage observer requires synchronous inspector responses',
    )
  }
  if (failure) {
    throw failure
  }
  return response
}

export function observeNativeCoverage(directory) {
  mkdirSync(directory, { recursive: true })
  const filename = path.join(
    directory,
    `observer-${process.pid}-${threadId}-${randomUUID()}.json`,
  )
  const metadata = { schemaVersion: 1, pid: process.pid, threadId }
  // Node's startup snapshot builder cannot serialize a live inspector session.
  // A separate ordinary V8 collection remains responsible for these processes.
  const skipped = process.execArgv.includes('--build-snapshot')
    ? 'startup-snapshot-build'
    : process.env.NODE_V8_COVERAGE
      ? 'native-v8-coverage-active'
      : undefined
  if (skipped) {
    writeFileSync(filename, JSON.stringify({ ...metadata, skipped }) + '\n')
    return
  }
  const session = new Session()
  const sources = new Map()
  const errors = []
  session.connect()
  session.on('Debugger.scriptParsed', ({ params }) => {
    if (!params.url.startsWith('file:')) {
      return
    }
    try {
      const { scriptSource } = post(session, 'Debugger.getScriptSource', {
        scriptId: params.scriptId,
      })
      sources.set(params.scriptId, {
        scriptId: params.scriptId,
        url: params.url,
        source: scriptSource,
      })
    } catch (error) {
      errors.push({
        scriptId: params.scriptId,
        url: params.url,
        message: error.message,
      })
    }
  })
  post(session, 'Debugger.enable')
  post(session, 'Profiler.enable')
  post(session, 'Profiler.startPreciseCoverage', {
    callCount: true,
    detailed: true,
  })
  process.once('exit', () => {
    try {
      const coverage = post(session, 'Profiler.takePreciseCoverage')
      const result = coverage.result.filter(script =>
        sources.has(script.scriptId),
      )
      writeFileSync(
        filename,
        JSON.stringify({
          ...metadata,
          timestamp: coverage.timestamp,
          result,
          sources: result.map(script => sources.get(script.scriptId)),
          errors,
        }) + '\n',
      )
    } catch (error) {
      writeFileSync(
        filename,
        JSON.stringify({
          ...metadata,
          errors: [...errors, { message: error.message }],
        }) + '\n',
      )
      process.exitCode ||= 1
    } finally {
      session.disconnect()
    }
  })
}

if (process.env.VOWEN_NATIVE_OBSERVER_DIR) {
  observeNativeCoverage(process.env.VOWEN_NATIVE_OBSERVER_DIR)
}

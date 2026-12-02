import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import {
  COMPONENTS_URL,
  PROBE_TIMEOUT_MS,
  assessComponents,
  monitoredName,
  parseComponents,
  planReport,
  planUnreachable,
  runCheck,
  severityRank,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/github-status-check/probe-github-status.mts'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-status-check/probe-github-status.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

describe('probe-github-status.mjs', () => {
  it('maps monitored component IDs and severity ranks accurately', () => {
    assert.equal(
      COMPONENTS_URL,
      'https://www.githubstatus.com/api/v2/components.json',
    )
    assert.equal(PROBE_TIMEOUT_MS, 8000)

    assert.equal(monitoredName('br0l2tvcx85d'), 'Actions')
    assert.equal(monitoredName('8l4ygp009s5s'), 'Git Operations')
    assert.equal(monitoredName('brv1bkgrwx7q'), 'API Requests')
    assert.equal(monitoredName('unmonitored-id'), '')

    assert.equal(severityRank('major_outage'), 4)
    assert.equal(severityRank('partial_outage'), 3)
    assert.equal(severityRank('degraded_performance'), 2)
    assert.equal(severityRank('under_maintenance'), 1)
    assert.equal(severityRank('operational'), 0)
    assert.equal(severityRank('unknown_status'), 0)
  })

  it('parseComponents handles valid payloads, missing components key, and shape drift truncation', () => {
    const invalidJson = parseComponents('{bad')
    assert.deepEqual(invalidJson.entries, [])
    assert.match(invalidJson.error ?? '', /^components\.json did not parse — /)

    for (const nonObject of ['null', '123', '"str"', '[]']) {
      const parsed = parseComponents(nonObject)
      assert.deepEqual(parsed.entries, [])
      assert.equal(
        parsed.error,
        'components.json root is not an object — cannot read components',
      )
    }

    assert.deepEqual({ ...parseComponents('{}') }, { entries: [] })

    const nonList = parseComponents(JSON.stringify({ components: {} }))
    assert.deepEqual(nonList.entries, [])
    assert.equal(
      nonList.error,
      'components.json "components" is not a list — cannot iterate',
    )

    const truncated = parseComponents(
      JSON.stringify({
        components: [
          { id: 'br0l2tvcx85d', status: 'degraded_performance' },
          null,
          { id: '8l4ygp009s5s', status: 'operational' },
        ],
      }),
    )
    assert.deepEqual(
      { ...truncated },
      {
        entries: [{ id: 'br0l2tvcx85d', status: 'degraded_performance' }],
        error:
          'components.json entry 1 lacks a string id/status — reporting from the 1 component(s) before it',
      },
    )

    const badTypes = parseComponents(
      JSON.stringify({
        components: [{ id: 'br0l2tvcx85d', status: 42 }],
      }),
    )
    assert.deepEqual(badTypes.entries, [])
    assert.match(badTypes.error ?? '', /^components\.json entry 0 lacks/)
  })

  it('assessComponents folds worst monitored severity and skips unmonitored components', () => {
    assert.deepEqual(
      {
        ...assessComponents([
          { id: 'other', status: 'major_outage' },
          { id: 'br0l2tvcx85d', status: 'operational' },
        ]),
      },
      {
        messages: '',
        worstSeverity: 0,
        worstStatus: 'operational',
      },
    )

    assert.deepEqual(
      {
        ...assessComponents([
          { id: 'br0l2tvcx85d', status: 'major_outage' },
          { id: '8l4ygp009s5s', status: 'degraded_performance' },
          { id: 'brv1bkgrwx7q', status: 'custom_unranked' },
        ]),
      },
      {
        messages:
          'Actions: major_outage Git Operations: degraded_performance API Requests: custom_unranked',
        worstSeverity: 4,
        worstStatus: 'major_outage',
      },
    )
  })

  it('planUnreachable and planReport format outputs, annotations, and exit codes', () => {
    assert.deepEqual(
      { ...planUnreachable() },
      {
        exitCode: 0,
        lines: [
          '::warning title=GitHub Status::githubstatus.com unreachable; CI results may be unreliable',
        ],
        outputs: {
          status: 'unknown',
          summary:
            '⚠️  githubstatus.com unreachable — cannot confirm GitHub health',
        },
      },
    )

    assert.deepEqual(
      {
        ...planReport(
          { messages: '', worstSeverity: 0, worstStatus: 'operational' },
          true,
        ),
      },
      {
        exitCode: 0,
        lines: ['ℹ️  All monitored GitHub components operational'],
        outputs: {
          status: 'operational',
          summary: 'All monitored GitHub components operational',
        },
      },
    )

    const degradedWithFail = planReport(
      {
        messages: 'Actions: degraded_performance',
        worstSeverity: 2,
        worstStatus: 'degraded_performance',
      },
      true,
    )
    assert.equal(degradedWithFail.exitCode, 0)
    assert.equal(degradedWithFail.lines.length, 1)

    const outageWithoutFail = planReport(
      {
        messages: 'Actions: major_outage',
        worstSeverity: 4,
        worstStatus: 'major_outage',
      },
      false,
    )
    assert.equal(outageWithoutFail.exitCode, 0)
    assert.equal(outageWithoutFail.lines.length, 1)

    const outageWithFail = planReport(
      {
        messages: 'Actions: partial_outage',
        worstSeverity: 3,
        worstStatus: 'partial_outage',
      },
      true,
    )
    assert.equal(outageWithFail.exitCode, 1)
    assert.equal(outageWithFail.lines.length, 2)
    assert.match(outageWithFail.lines[1] ?? '', /^::error /)
  })

  it('runCheck handles transport errors, non-ok HTTP, empty body, and shape-drift stderr logging', async () => {
    const outputs: string[] = []
    const logs: string[] = []
    const errors: string[] = []

    const reset = () => {
      outputs.length = 0
      logs.length = 0
      errors.length = 0
    }

    assert.equal(
      await runCheck({
        appendOutput: line => outputs.push(line),
        failOnIncident: true,
        fetchImpl: async () => {
          throw new Error('network down')
        },
        log: line => logs.push(line),
        logError: line => errors.push(line),
      }),
      0,
    )
    assert.equal(outputs[0], 'status=unknown')
    assert.equal(errors.length, 0)

    reset()
    assert.equal(
      await runCheck({
        appendOutput: line => outputs.push(line),
        failOnIncident: true,
        fetchImpl: async () => ({
          ok: false,
          text: async () => 'should not be read',
        }),
        log: line => logs.push(line),
        logError: line => errors.push(line),
      }),
      0,
    )
    assert.equal(outputs[0], 'status=unknown')

    reset()
    assert.equal(
      await runCheck({
        appendOutput: line => outputs.push(line),
        failOnIncident: true,
        fetchImpl: async () => ({
          ok: true,
          text: async () => '',
        }),
        log: line => logs.push(line),
        logError: line => errors.push(line),
      }),
      0,
    )
    assert.equal(outputs[0], 'status=unknown')

    reset()
    assert.equal(
      await runCheck({
        appendOutput: line => outputs.push(line),
        failOnIncident: true,
        fetchImpl: async () => ({
          ok: true,
          text: async () => '{invalid',
        }),
        log: line => logs.push(line),
        logError: line => errors.push(line),
      }),
      0,
    )
    assert.equal(outputs[0], 'status=operational')
    assert.equal(errors.length, 1)
    assert.match(errors[0] ?? '', /^⚠️  github-status-check: /)
  })

  it('runCheck() uses default GITHUB_OUTPUT sink and errors when GITHUB_OUTPUT is missing', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'probe-status-out-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const prevGithubOutput = process.env.GITHUB_OUTPUT
    const prevFailOnIncident = process.env.FAIL_ON_INCIDENT
    const prevFetch = globalThis.fetch
    const origLog = console.log
    const origError = console.error

    try {
      delete process.env.GITHUB_OUTPUT
      delete process.env.FAIL_ON_INCIDENT
      globalThis.fetch = (async () => ({
        ok: true,
        text: async () => JSON.stringify({ components: [] }),
      })) as typeof fetch
      console.log = () => {}
      console.error = () => {}

      await assert.rejects(() => runCheck(), /GITHUB_OUTPUT is not set/)

      const outFile = path.join(dir, 'github-output.txt')
      process.env.GITHUB_OUTPUT = outFile
      const code = await runCheck()
      assert.equal(code, 0)
      assert.equal(
        readFileSync(outFile, 'utf8'),
        'status=operational\nsummary=All monitored GitHub components operational\n',
      )
    } finally {
      globalThis.fetch = prevFetch
      console.log = origLog
      console.error = origError
      if (prevGithubOutput === undefined) {
        delete process.env.GITHUB_OUTPUT
      } else {
        process.env.GITHUB_OUTPUT = prevGithubOutput
      }
      if (prevFailOnIncident === undefined) {
        delete process.env.FAIL_ON_INCIDENT
      } else {
        process.env.FAIL_ON_INCIDENT = prevFailOnIncident
      }
    }
  })

  function runEntrypointWorker(
    argv1: string,
    githubOutput?: string,
  ): Promise<{ exitCode: number | string | undefined }> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(
        `
      import process from 'node:process'
      import { parentPort, workerData } from 'node:worker_threads'

      process.argv[1] = workerData.argv1
      if (workerData.githubOutput !== undefined) {
        process.env.GITHUB_OUTPUT = workerData.githubOutput
      }
      globalThis.fetch = async () => ({
        ok: true,
        text: async () => JSON.stringify({ components: [] }),
      })
      console.log = () => {}
      await import(workerData.targetUrl)
      if (workerData.githubOutput !== undefined) {
        await new Promise(r => setTimeout(r, 25))
      }
      parentPort.postMessage({ exitCode: process.exitCode })
      `,
        {
          eval: true,
          workerData: { argv1, githubOutput, targetUrl: TARGET_URL },
        },
      )
      worker.on('message', resolve)
      worker.on('error', reject)
    })
  }

  it('entrypoint guard handles empty argv[1], missing path, and symlinked async main execution', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'probe-status-entry-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const symlinkPath = path.join(dir, 'probe-link.mjs')
    symlinkSync(TARGET_PATH, symlinkPath)
    const missingPath = path.join(dir, 'missing.mjs')
    const outFile = path.join(dir, 'github-output.txt')

    const emptyResult = await runEntrypointWorker('')
    assert.equal(emptyResult.exitCode, undefined)

    const missingResult = await runEntrypointWorker(missingPath)
    assert.equal(missingResult.exitCode, undefined)

    const symlinkResult = await runEntrypointWorker(symlinkPath, outFile)
    assert.equal(symlinkResult.exitCode, 0)
    assert.equal(
      readFileSync(outFile, 'utf8'),
      'status=operational\nsummary=All monitored GitHub components operational\n',
    )
  })
})

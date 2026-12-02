import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  Assessment,
  COMPONENTS_URL as ComponentsUrlDecl,
  ComponentEntry,
  FetchLike,
  PROBE_TIMEOUT_MS as ProbeTimeoutMsDecl,
  ParsedComponents,
  Report,
  assessComponents as AssessComponentsDecl,
  monitoredName as MonitoredNameDecl,
  parseComponents as ParseComponentsDecl,
  planReport as PlanReportDecl,
  planUnreachable as PlanUnreachableDecl,
  runCheck as RunCheckDecl,
  severityRank as SeverityRankDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/github-status-check/probe-github-status.d.mts'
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

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/github-status-check/probe-github-status.d.mts',
    import.meta.url,
  ),
)

describe('probe-github-status.d.mts', () => {
  it('declares every runtime export and type surface matching probe-github-status.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface ComponentEntry',
      'export interface ParsedComponents',
      'export interface Assessment',
      'export interface Report',
      'export interface FetchLike',
      'export declare const COMPONENTS_URL: string',
      'export declare const PROBE_TIMEOUT_MS: number',
      'export declare function monitoredName(id: string): string',
      'export declare function severityRank(status: string): number',
      'export declare function parseComponents(body: string): ParsedComponents',
      'export declare function assessComponents(',
      'export declare function planUnreachable(): Report',
      'export declare function planReport(',
      'export declare function runCheck(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedComponentsUrl: typeof ComponentsUrlDecl = COMPONENTS_URL
    const typedProbeTimeoutMs: typeof ProbeTimeoutMsDecl = PROBE_TIMEOUT_MS
    const typedMonitoredName: typeof MonitoredNameDecl = monitoredName
    const typedSeverityRank: typeof SeverityRankDecl = severityRank
    const typedParseComponents: typeof ParseComponentsDecl = parseComponents
    const typedAssessComponents: typeof AssessComponentsDecl = assessComponents
    const typedPlanUnreachable: typeof PlanUnreachableDecl = planUnreachable
    const typedPlanReport: typeof PlanReportDecl = planReport
    const typedRunCheck: typeof RunCheckDecl = runCheck

    assert.equal(
      typedComponentsUrl,
      'https://www.githubstatus.com/api/v2/components.json',
    )
    assert.equal(typedProbeTimeoutMs, 8000)
    assert.equal(typedMonitoredName('br0l2tvcx85d'), 'Actions')
    assert.equal(typedSeverityRank('major_outage'), 4)

    const parsed: ParsedComponents = typedParseComponents(
      JSON.stringify({
        components: [{ id: 'br0l2tvcx85d', status: 'degraded_performance' }],
      }),
    )
    assert.equal(parsed.error, undefined)

    const entries: readonly ComponentEntry[] = parsed.entries
    const assessment: Assessment = typedAssessComponents(entries)
    assert.equal(assessment.worstStatus, 'degraded_performance')

    const report: Report = typedPlanReport(assessment, true)
    assert.equal(report.exitCode, 0)

    const unreachable: Report = typedPlanUnreachable()
    assert.equal(unreachable.outputs.status, 'unknown')
    assert.equal(typeof typedRunCheck, 'function')
  })

  it('typed FetchLike and runCheck contracts work end-to-end without network or repo mutation', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'probe-status-decl-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const outputs: string[] = []
    const logs: string[] = []
    const errors: string[] = []
    const fetchMock: FetchLike = async (_url, init) => {
      assert.ok(init?.signal instanceof AbortSignal)
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            components: [{ id: '8l4ygp009s5s', status: 'partial_outage' }],
          }),
      }
    }

    const exitCode = await runCheck({
      appendOutput: line => outputs.push(line),
      failOnIncident: true,
      fetchImpl: fetchMock,
      log: line => logs.push(line),
      logError: line => errors.push(line),
    })

    assert.equal(exitCode, 1)
    assert.deepEqual(errors, [])
    assert.deepEqual(outputs, [
      'status=partial_outage',
      'summary=⚠️  Git Operations: partial_outage',
    ])
    assert.equal(logs.length, 2)
  })
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { evaluateFileWrite } from '../../../../packages/check/codify/check-shell-hook.mts'
import { checkTimelessDocsText } from '../../../../packages/check/codify/check-timeless-docs.mts'
import {
  buildLawScorecard,
  renderScorecardJson,
  renderScorecardMarkdown,
  runScorecardCli,
  scorecardToSarif,
} from '../../../../packages/check/codify/scorecard.mts'
import { createWarmLawEngine } from '../../../../packages/check/codify/warm-law-engine.mts'
import { dispatchDaemonRequest } from '../../../../src/vowen/daemon.mts'
import { stateStore } from '../../../../src/vowen/mcp/state.mts'
import { service } from '../../../../src/vowen/mcp/tools.mts'

test('warm law engine delivers sub-5ms pre-edit verdicts and ready-to-apply auto-fix patches', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-warm-engine-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/clean.mts'), 'export const ok = 1\n')

    const engine = createWarmLawEngine()
    const ctx = engine.warmRepo(root)
    assert.equal(ctx.index.files.length, 1)

    // Warm up JIT once, then verify sub-5ms incremental verdict with auto-fix patch
    engine.evaluatePreEdit({
      rootDir: root,
      filePath: 'src/clean.mts',
      content: 'export const ok = 1\n',
    })

    const badSource = [
      'export const ts = new Date().getTime()',
      'export const n = parseInt(raw, 10)',
      'export const sorted = items.sort()',
    ].join('\n')

    const verdict = engine.evaluatePreEdit({
      rootDir: root,
      filePath: 'src/bad.mts',
      content: badSource,
      includePatch: true,
    })

    assert.equal(verdict.ok, false)
    assert.equal(verdict.decision, 'block')
    assert.equal(verdict.warmRepo, true)
    assert.ok(
      verdict.elapsedMs < 5,
      `Expected warm pre-edit latency < 5 ms, got ${verdict.elapsedMs} ms`,
    )
    assert.equal(verdict.violations.length, 3)
    assert.equal(verdict.autoFix.canFix, true)
    assert.ok(verdict.autoFix.fixedContent)
    assert.ok(verdict.autoFix.patch?.includes('--- a/src/bad.mts'))

    // Applying the ready-to-apply auto-fix produces a clean pre-edit verdict
    const afterFix = engine.evaluatePreEdit({
      rootDir: root,
      filePath: 'src/bad.mts',
      content: verdict.autoFix.fixedContent!,
    })
    assert.equal(afterFix.ok, true)
    assert.equal(afterFix.decision, 'allow')
    assert.deepEqual(afterFix.violations, [])

    // Also blocks Rolldown config violations and generated-file writes
    const rdVerdict = engine.evaluatePreEdit({
      rootDir: root,
      filePath: 'rolldown.config.mts',
      content: 'export default { output: { minify: true } }\n',
    })
    assert.equal(rdVerdict.decision, 'block')
    assert.ok(rdVerdict.violations.some(v => v.source === 'rolldown-config'))

    const genVerdict = engine.evaluatePreEdit({
      rootDir: root,
      filePath: 'data/out.generated.json',
      content: '{}\n',
    })
    assert.equal(genVerdict.decision, 'block')
    assert.ok(genVerdict.violations.some(v => v.source === 'write-guard'))

    assert.equal(engine.status().warmRepos.length, 1)
    assert.equal(engine.invalidateRepo(root), true)
    assert.equal(engine.status().warmRepos.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('MCP check_edit tool and PreToolUse write hook enforce source invariants and Rolldown hygiene', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-law-'))
  try {
    const api = service(stateStore(home))
    const verdict = api.call('check_edit', {
      root: home,
      filePath: 'src/util.mts',
      content: 'export const x = new Date().getTime()\n',
      includePatch: true,
    }) as {
      ok: boolean
      decision: string
      autoFix: { canFix: boolean; fixedContent?: string; patch?: string }
    }
    assert.equal(verdict.ok, false)
    assert.equal(verdict.decision, 'block')
    assert.equal(verdict.autoFix.canFix, true)
    assert.equal(verdict.autoFix.fixedContent, 'export const x = Date.now()\n')
    assert.ok(verdict.autoFix.patch?.includes('+export const x = Date.now()'))

    const hookBad = evaluateFileWrite('src/bad.mts', {
      content: 'export const x: any = 1\n',
    })
    assert.equal(hookBad.decision, 'block')
    assert.ok(hookBad.violations.some(v => v.rule === 'source-invariants'))

    const hookRd = evaluateFileWrite('rolldown.config.mts', {
      content: 'export default { output: { minify: true } }\n',
    })
    assert.equal(hookRd.decision, 'block')
    assert.ok(hookRd.violations.some(v => v.rule === 'rolldown-config'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('quantified law scorecard emits valid JSON, SARIF 2.1.0, and timeless Markdown', () => {
  const scorecard = buildLawScorecard()
  assert.equal(scorecard.ok, true)
  assert.equal(scorecard.totals.totalLaws, 1223)
  assert.equal(scorecard.totals.compliancePct, 100)
  assert.ok(scorecard.totals.autoFixableLaws >= 270)

  const jsonParsed = JSON.parse(renderScorecardJson(scorecard)) as {
    schemaVersion: number
    ok: boolean
  }
  assert.equal(jsonParsed.schemaVersion, 1)
  assert.equal(jsonParsed.ok, true)

  const sarif = scorecardToSarif(scorecard)
  assert.equal(sarif.version, '2.1.0')
  assert.equal(sarif.runs[0]!.results.length, 0)

  const md = renderScorecardMarkdown(scorecard)
  assert.ok(md.includes('# Code-is-Law Impact Scorecard'))
  assert.ok(md.includes('## Category Breakdown'))
  assert.ok(md.includes('## Per-Law Impact'))
  // Scorecard Markdown itself obeys timeless-docs policy
  assert.deepEqual(checkTimelessDocsText('docs/scorecard.md', md), [])

  assert.equal(runScorecardCli(['--json']), 0)
  assert.equal(runScorecardCli(['--sarif']), 0)
  assert.equal(runScorecardCli(['--markdown']), 0)
})

test('daemon dispatchDaemonRequest exercises warm_repo, check_edit, law_status, invalidate_repo, and validation paths', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-dispatch-'))
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-home-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export const v = 1\n')
    const lawEngine = createWarmLawEngine()
    const api = service(stateStore(home), undefined, undefined, lawEngine)

    const warmed = (await dispatchDaemonRequest(
      { operation: 'warm_repo', rootDir: root },
      { api, lawEngine },
    )) as { rootDir: string; indexedFiles: number }
    assert.equal(warmed.indexedFiles, 1)

    const verdict = (await dispatchDaemonRequest(
      {
        operation: 'check_edit',
        rootDir: root,
        filePath: 'src/edit.mts',
        content: 'export const t = new Date().getTime()\n',
      },
      { api, lawEngine },
    )) as {
      ok: boolean
      warmRepo: boolean
      elapsedMs: number
      autoFix: { canFix: boolean; fixedContent?: string }
    }
    assert.equal(verdict.ok, false)
    assert.equal(verdict.warmRepo, true)
    assert.ok(verdict.elapsedMs < 5)
    assert.equal(verdict.autoFix.canFix, true)
    assert.equal(verdict.autoFix.fixedContent, 'export const t = Date.now()\n')

    const status = (await dispatchDaemonRequest(
      { operation: 'law_status' },
      { api, lawEngine },
    )) as { warmRepos: string[]; evaluations: number }
    assert.equal(status.warmRepos.length, 1)
    assert.equal(status.evaluations, 1)

    const inv = (await dispatchDaemonRequest(
      { operation: 'invalidate_repo', rootDir: root },
      { api, lawEngine },
    )) as { invalidated: boolean }
    assert.equal(inv.invalidated, true)

    await assert.rejects(
      dispatchDaemonRequest(
        { operation: 'check_edit', rootDir: root },
        { api, lawEngine },
      ),
      /Invalid check_edit request/,
    )
    await assert.rejects(
      dispatchDaemonRequest(
        { operation: 'warm_repo', rootDir: '' },
        { api, lawEngine },
      ),
      /Invalid warm_repo rootDir/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

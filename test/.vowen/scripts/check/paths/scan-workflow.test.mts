import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  clearFindings,
  getFindings,
} from '../../../../../.vowen/scripts/check/paths/state.mts'
import {
  WORKFLOW_GH_EXPR_PATH_RE,
  WORKFLOW_PATH_RE,
  isInsideComputePathsBlock,
  scanWorkflowFile,
} from '../../../../../.vowen/scripts/check/paths/scan-workflow.mts'

test('workflow path regexes match shell and GitHub expression path forms', () => {
  WORKFLOW_PATH_RE.lastIndex = 0
  assert.ok(WORKFLOW_PATH_RE.test('build/${MODE}/${ARCH}/out/Final'))

  WORKFLOW_GH_EXPR_PATH_RE.lastIndex = 0
  assert.ok(
    WORKFLOW_GH_EXPR_PATH_RE.test(
      'build/${{ matrix.mode }}/linux-x64/out/Compressed',
    ),
  )
})

test('isInsideComputePathsBlock identifies compute-paths steps by name or id', () => {
  const lines = [
    'steps:',
    '  - name: Compute cli paths',
    '    run: echo ok',
    '  - name: Build binary',
    '    id: stub-paths',
    '    run: echo ok',
    '  - name: Regular step',
    '    id: regular',
    '    run: echo ok',
    '  - name: Next step',
    '    run: echo next',
  ]

  assert.equal(isInsideComputePathsBlock(lines, 2), true)
  assert.equal(isInsideComputePathsBlock(lines, 5), true)
  assert.equal(isInsideComputePathsBlock(lines, 8), false)

  // Step without subsequent steps before EOF.
  const tailLines = ['  - name: Lonely step', '    run: echo x']
  assert.equal(isInsideComputePathsBlock(tailLines, 1), false)

  // No `- name:` within 60 lines above.
  const noStepLines = Array.from({ length: 65 }, (_, i) => `  line-${i}`)
  assert.equal(isInsideComputePathsBlock(noStepLines, 64), false)
})

test('scanWorkflowFile handles missing files and reports Rules C, D, and H', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-workflow-'))
  t.after(() => {
    clearFindings()
    rmSync(dir, { recursive: true, force: true })
  })
  clearFindings()

  scanWorkflowFile(dir, '.github/workflows/missing.yml')
  assert.equal(getFindings().length, 0)

  const rel = '.github/workflows/ci.yml'
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  writeFileSync(
    path.join(dir, rel),
    [
      'name: CI .cache/ignored-in-name',
      'jobs:',
      '  build:',
      '    steps:',
      '      - name: Compute cli paths',
      '        run: echo build/${MODE}/${ARCH}/out/Final build/${MODE}/${ARCH}/out/Final',
      '      - name: Step one',
      '        run: |',
      '          # build/prod/linux-x64/wasm/out/Final',
      '          # harmless comment',
      '          echo build/${MODE}/${ARCH}/out/Final',
      '          echo build/${{ matrix.mode }}/linux-x64/out/Release',
      '      - name: Step two',
      '        run: |',
      '          ls build/${MODE}/${ARCH}/out/Final',
      '          ls build/${{ matrix.mode }}/linux-x64/out/Release',
      '          ls build/${MODE}/${ARCH}/out/Stripped',
      '          rm -rf .cache/unowned',
    ].join('\n'),
    'utf8',
  )

  scanWorkflowFile(dir, rel)
  const findings = getFindings()
  const byRule = new Map<string, number>()
  for (const f of findings) {
    byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1)
  }

  // Rule H: 1 (.cache/unowned)
  // Rule C: 2 for shell expr path + 2 for GH expr path = 4 (Stripped appears once, Compute block exempt)
  // Rule D: 1 (# build/prod/linux-x64/wasm/out/Final)
  assert.equal(byRule.get('H'), 1)
  assert.equal(byRule.get('C'), 4)
  assert.equal(byRule.get('D'), 1)
  assert.equal(findings.length, 6)
})

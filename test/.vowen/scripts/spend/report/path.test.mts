import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { VOWEN_REPORTS_DIR } from '../../../../../.vowen/scripts/paths/runtime.mts'
import {
  REPORT_ASSETS_DIR_NAME,
  REPORT_INDEX_NAME,
  SPEND_REPORT_SCRIPT,
  osc8Href,
  osc8Link,
  spendReportPath,
  vowenReportAssetPath,
  vowenReportAssetsDir,
  vowenReportDir,
  vowenReportPath,
  vowenReportsRoot,
} from '../../../../../.vowen/scripts/spend/report/path.mts'

test('constants and vowenReportsRoot return expected layout paths', () => {
  assert.equal(SPEND_REPORT_SCRIPT, 'spend-report')
  assert.equal(REPORT_INDEX_NAME, 'index.html')
  assert.equal(REPORT_ASSETS_DIR_NAME, 'assets')
  assert.equal(vowenReportsRoot(), VOWEN_REPORTS_DIR)
})

test('report directory, index, and asset path helpers resolve with defaults and custom roots', () => {
  const customRoot = path.join(os.tmpdir(), 'custom-vowen-reports')

  assert.equal(vowenReportDir('demo'), path.join(VOWEN_REPORTS_DIR, 'demo'))
  assert.equal(
    vowenReportDir('demo', customRoot),
    path.join(customRoot, 'demo'),
  )

  assert.equal(
    vowenReportPath('demo'),
    path.join(VOWEN_REPORTS_DIR, 'demo', REPORT_INDEX_NAME),
  )
  assert.equal(
    vowenReportPath('demo', customRoot),
    path.join(customRoot, 'demo', REPORT_INDEX_NAME),
  )

  assert.equal(
    vowenReportAssetsDir('demo'),
    path.join(VOWEN_REPORTS_DIR, 'demo', REPORT_ASSETS_DIR_NAME),
  )
  assert.equal(
    vowenReportAssetsDir('demo', customRoot),
    path.join(customRoot, 'demo', REPORT_ASSETS_DIR_NAME),
  )

  assert.equal(
    vowenReportAssetPath('demo', 'data.json'),
    path.join(VOWEN_REPORTS_DIR, 'demo', REPORT_ASSETS_DIR_NAME, 'data.json'),
  )
  assert.equal(
    vowenReportAssetPath('demo', 'data.json', customRoot),
    path.join(customRoot, 'demo', REPORT_ASSETS_DIR_NAME, 'data.json'),
  )

  assert.equal(
    spendReportPath(),
    path.join(VOWEN_REPORTS_DIR, SPEND_REPORT_SCRIPT, REPORT_INDEX_NAME),
  )
  assert.equal(
    spendReportPath(customRoot),
    path.join(customRoot, SPEND_REPORT_SCRIPT, REPORT_INDEX_NAME),
  )
})

test('vowenReportAssetPath rejects empty, nested, or parent-segment names', () => {
  const customRoot = path.join(os.tmpdir(), 'custom-vowen-reports')
  for (const invalid of [
    '',
    'nested/data.json',
    '/abs.json',
    '..',
    '../escape.json',
  ]) {
    assert.throws(
      () => vowenReportAssetPath('demo', invalid, customRoot),
      /Invalid report asset name/,
    )
  }
})

test('osc8Href and osc8Link wrap URLs and targets in OSC 8 hyperlink sequences', () => {
  assert.equal(
    osc8Href('https://example.test/report', 'Report'),
    '\u001B]8;;https://example.test/report\u0007Report\u001B]8;;\u0007',
  )

  const inRoot = vowenReportPath('spend-report')
  const inRootLink = osc8Link(inRoot, 'Spend')
  assert.match(
    inRootLink,
    /^\u001B\]8;;https:\/\/vowen-reports\.localhost(?::\d+)?\/spend-report\/index\.html\u0007Spend\u001B\]8;;\u0007$/,
  )

  const outsideTarget = path.join(os.tmpdir(), 'outside-report.html')
  const expectedFileHref = pathToFileURL(outsideTarget).href
  assert.equal(
    osc8Link(outsideTarget, 'Outside'),
    `\u001B]8;;${expectedFileHref}\u0007Outside\u001B]8;;\u0007`,
  )
})

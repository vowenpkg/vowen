import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import rule, {
  enginesFloorFor,
  floorMajorFor,
  nearestEnginesNodeFloor,
  parseNodeFloorMajor,
} from '../../../../../../.config/oxlint-plugin/vowen/no-runtime-features-below-engine-floor/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-runtime-features-below-engine-floor', () => {
  it('flags runtime methods newer than the package engines.node floor', () => {
    new RuleTester().run('no-runtime-features-below-engine-floor', rule, {
      valid: [
        {
          code: 'export const last = [1, 2, 3].findLast(x => x > 1)\n',
          packageJson: { engines: { node: '>=22.0.0' } },
        },
        {
          code: 'export const sorted = [3, 1, 2].toSorted()\n',
          filename: 'scripts/helper.mts',
          packageJson: { engines: { node: '>=18.0.0' } },
        },
        {
          code: 'export const last = [1, 2, 3].findLast(x => x > 1)\n',
          filename: 'polyfills/array.mts',
          packageJson: { engines: { node: '>=16.0.0' } },
        },
        {
          code: 'export const grouped = getHelper().groupBy([1, 2], x => String(x))\n',
          packageJson: { engines: { node: '>=16.0.0' } },
        },
        {
          code: 'export const last = [1, 2, 3].findLast(x => x > 1)\n',
        },
      ],
      invalid: [
        {
          code: 'export const last = [1, 2, 3].findLast(x => x > 1)\n',
          packageJson: { engines: { node: '>=16.0.0' } },
          errors: [{ messageId: 'belowEngineFloor' }],
        },
        {
          code: 'export const rev = [1, 2, 3].toReversed()\n',
          packageJson: { engines: { node: '>=18.0.0' } },
          errors: [{ messageId: 'belowEngineFloor' }],
        },
        {
          code: 'export const sorted = [3, 1, 2].toSorted()\n',
          packageJson: { engines: { node: '>=18.0.0' } },
          errors: [{ messageId: 'belowEngineFloorOscillates' }],
        },
        {
          code: 'export const grouped = Object.groupBy([1, 2], x => String(x))\n',
          packageJson: { engines: { node: '>=20.0.0' } },
          errors: [{ messageId: 'belowEngineFloor' }],
        },
        {
          code: 'export const rev = [1, 2, 3].toReversed()\n',
          filename: '.claude/hooks/vowen/sample/index.mts',
          packageJson: { engines: { node: '>=24.0.0' } },
          errors: [{ messageId: 'belowEngineFloor' }],
        },
        {
          code: 'export const rev = [1, 2, 3].toReversed()\n',
          filename: '.claude/hooks/vowen/sample/index.mts',
          errors: [{ messageId: 'belowEngineFloor' }],
        },
      ],
    })
  })

  it('parses floor ranges, walks malformed package.json, and caches by directory', () => {
    assert.equal(parseNodeFloorMajor('evergreen'), undefined)
    assert.equal(parseNodeFloorMajor('>=18.20.8'), 18)

    const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'floor-test-'))
    try {
      writeFileSync(path.join(tmpdir, 'package.json'), '{malformed')
      assert.equal(nearestEnginesNodeFloor(tmpdir), undefined)
      const fileA = path.join(tmpdir, 'a.mts')
      const fileB = path.join(tmpdir, 'b.mts')
      assert.equal(enginesFloorFor(fileA), undefined)
      assert.equal(enginesFloorFor(fileB), undefined)
      assert.equal(
        floorMajorFor(path.join(tmpdir, '.claude', 'hooks', 'sample.mts')),
        18,
      )
    } finally {
      rmSync(tmpdir, { recursive: true, force: true })
    }

    const emptyVisitors = rule.create({
      filename: '',
      report() {},
    } as Parameters<typeof rule.create>[0])
    assert.deepEqual(emptyVisitors, {})
  })
})

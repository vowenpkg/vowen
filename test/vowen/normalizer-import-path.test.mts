import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'

import { normalizerImportSourceForFile } from '../../.config/oxlint-plugin/vowen/paths-are-normalized-before-match-at-edit/index.mts'

test('builds normalizer imports for rendered template paths', () => {
  const cwd = process.cwd()
  const cases = [
    ['.vowen/scripts/check/sample.mts', '../paths/normalize.mts'],
    [
      'packages/ai/catalog/hooks/vowen/sample/index.mts',
      '../../../../../.vowen/scripts/paths/normalize.mts',
    ],
    [
      '.config/oxlint-plugin/vowen/rule/index.mts',
      '../../../../.vowen/scripts/paths/normalize.mts',
    ],
    [
      'template/base/conditional/test/.config/repo/vitest.settings.mts',
      '../../.vowen/scripts/paths/normalize.mts',
    ],
    [
      '.claude/hooks/vowen/sample/index.mts',
      '../../../../.vowen/scripts/paths/normalize.mts',
    ],
  ] as const

  for (const [file, expected] of cases) {
    assert.equal(
      normalizerImportSourceForFile(path.resolve(cwd, file), cwd),
      expected,
      file,
    )
  }
})

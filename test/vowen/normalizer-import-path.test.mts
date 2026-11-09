import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'

import { normalizerImportSourceForFile } from '../../template/base/universal/.config/vowen/oxlint-plugin/vowen/paths-are-normalized-before-match-at-edit/index.mts'

test('builds normalizer imports for rendered template paths', () => {
  const cwd = process.cwd()
  const cases = [
    [
      'template/base/universal/scripts/vowen/check/sample.mts',
      '../paths/normalize.mts',
    ],
    [
      'template/base/universal/.claude/hooks/vowen/sample/index.mts',
      '../../../../scripts/vowen/paths/normalize.mts',
    ],
    [
      'template/base/universal/.config/vowen/oxlint-plugin/vowen/rule/index.mts',
      '../../../../../scripts/vowen/paths/normalize.mts',
    ],
    [
      'template/base/conditional/test/.config/repo/vitest.settings.mts',
      '../../scripts/vowen/paths/normalize.mts',
    ],
    [
      '.claude/hooks/vowen/sample/index.mts',
      '../../../../scripts/vowen/paths/normalize.mts',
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

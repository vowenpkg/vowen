import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import * as platform from '../../../.vowen/scripts/constants/platform.mts'

test('platform predicates are provided by the standalone category module', () => {
  assert.equal(platform.isWin32(), process.platform === 'win32')
  assert.equal(platform.isDarwin(), process.platform === 'darwin')
  assert.equal(platform.isPosix(), process.platform !== 'win32')
  const setupSource = readFileSync(
    new URL(
      '../../../.vowen/scripts/setup/ai-clients/tools.mts',
      import.meta.url,
    ),
    'utf8',
  )
  assert.match(
    setupSource,
    /import \{ isWin32 \} from '\.\.\/\.\.\/constants\/platform\.mts'/,
  )
})

test('platform category module does not initialize path runtime', () => {
  const source = readFileSync(
    new URL('../../../.vowen/scripts/constants/platform.mts', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(source, /paths(?:\/runtime)?\.mts|node:path/)
})

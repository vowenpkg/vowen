import assert from 'node:assert/strict'
import test from 'node:test'

import { VOWEN_PACK_VERSION } from '../../../../../../../template/base/universal/.vowen/scripts/constants/vowen-pack-version.generated.mts'

test('VOWEN_PACK_VERSION is a non-empty semver string', () => {
  assert.equal(typeof VOWEN_PACK_VERSION, 'string')
  assert.ok(VOWEN_PACK_VERSION.length > 0)
  assert.match(
    VOWEN_PACK_VERSION,
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
  )
})

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  httpDownload,
  httpRequest,
} from '../../../../../../.vowen/scripts/setup/security/lib/http.mts'
import { httpDownload as directHttpDownload } from '../../../../../../.vowen/scripts/setup/security/lib/http/download.mts'
import { httpRequest as directHttpRequest } from '../../../../../../.vowen/scripts/setup/security/lib/http/request.mts'

test('re-exports httpDownload and httpRequest from ./http/* modules', () => {
  assert.strictEqual(httpDownload, directHttpDownload)
  assert.strictEqual(httpRequest, directHttpRequest)
})

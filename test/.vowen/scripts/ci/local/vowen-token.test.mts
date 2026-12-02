import assert from 'node:assert/strict'
import test from 'node:test'

import { localCiVowenTokenEnvironment } from '../../../../../.vowen/scripts/ci/local/vowen-token.mts'

test('localCiVowenTokenEnvironment preserves SOCKET_API_TOKEN with null prototype', () => {
  const input: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    SOCKET_API_TOKEN: 'vowen_tok_12345',
  }

  const result = localCiVowenTokenEnvironment(input)

  assert.equal(Object.getPrototypeOf(result), null)
  assert.equal(result['PATH'], '/usr/bin')
  assert.equal(result['SOCKET_API_TOKEN'], 'vowen_tok_12345')
  assert.notEqual(result, input)
})

test('localCiVowenTokenEnvironment omits SOCKET_API_TOKEN override when absent or empty', () => {
  const withoutToken = localCiVowenTokenEnvironment({ HOME: '/tmp/home' })
  assert.equal(Object.getPrototypeOf(withoutToken), null)
  assert.equal(withoutToken['HOME'], '/tmp/home')
  assert.equal(Object.hasOwn(withoutToken, 'SOCKET_API_TOKEN'), false)

  const emptyToken = localCiVowenTokenEnvironment({
    HOME: '/tmp/home',
    SOCKET_API_TOKEN: '',
  })
  assert.equal(Object.getPrototypeOf(emptyToken), null)
  assert.equal(emptyToken['SOCKET_API_TOKEN'], '')
})

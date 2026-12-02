import assert from 'node:assert/strict'
import test from 'node:test'

import {
  VOWEN_BOT,
  VOWEN_BOT_AUTHOR,
} from '../../../../.vowen/scripts/constants/bot-identity.mts'

test('VOWEN_BOT defines canonical bot name and noreply email', () => {
  assert.deepEqual(VOWEN_BOT, {
    email: '94589996+socket-bot@users.noreply.github.com',
    name: 'Vowen Bot',
  })
  assert.match(VOWEN_BOT.email, /^\d+\+[^@]+@users\.noreply\.github\.com$/)
})

test('VOWEN_BOT_AUTHOR formats VOWEN_BOT as Name <email>', () => {
  assert.equal(
    VOWEN_BOT_AUTHOR,
    'Vowen Bot <94589996+socket-bot@users.noreply.github.com>',
  )
  assert.equal(VOWEN_BOT_AUTHOR, `${VOWEN_BOT.name} <${VOWEN_BOT.email}>`)
})

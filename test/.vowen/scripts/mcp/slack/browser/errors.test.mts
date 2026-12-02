import assert from 'node:assert/strict'
import test from 'node:test'

import { SlackSignInRequiredError } from '../../../../../../.vowen/scripts/mcp/slack/browser/errors.mts'

test('SlackSignInRequiredError sets name and message', () => {
  const error = new SlackSignInRequiredError()

  assert.equal(error instanceof Error, true)
  assert.equal(error instanceof SlackSignInRequiredError, true)
  assert.equal(error.name, 'SlackSignInRequiredError')
  assert.equal(error.message, 'Slack sign-in is open in the browser window.')
})

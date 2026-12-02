import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'
import {
  configPathFor,
  expandHome,
  statePathFor,
  teamActivityDir,
  voiceCardPath,
  voiceDir,
  vowenHooksDir,
} from '../../../../.vowen/scripts/paths/team-activity.mts'

test('team-activity path resolvers derive under vowen home hooks dir', t => {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), 'team-activity-paths-'))
  setPath('socket-user-dir', tempHome)
  t.after(() => {
    clearPath('socket-user-dir')
    rmSync(tempHome, { recursive: true, force: true })
  })

  const expectedHooks = path.join(tempHome, '_vowen', 'hooks')
  const expectedTeamActivity = path.join(expectedHooks, 'team-activity')
  const expectedVoice = path.join(expectedHooks, 'voice')

  assert.equal(vowenHooksDir(), expectedHooks)
  assert.equal(teamActivityDir(), expectedTeamActivity)
  assert.equal(
    configPathFor('default'),
    path.join(expectedTeamActivity, 'default.json'),
  )
  assert.equal(
    statePathFor('/tmp/watch/default.json'),
    '/tmp/watch/default.json.state.json',
  )
  assert.equal(voiceDir(), expectedVoice)
  assert.equal(voiceCardPath('octocat'), path.join(expectedVoice, 'octocat.md'))
})

test('expandHome expands leading ~/ and preserves other paths', t => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'team-activity-home-'))
  t.mock.method(os, 'homedir', () => fakeHome)
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }))

  assert.equal(expandHome('~/work/config.json'), `${fakeHome}/work/config.json`)
  assert.equal(expandHome('~/'), `${fakeHome}/`)
  assert.equal(expandHome('/abs/path/config.json'), '/abs/path/config.json')
  assert.equal(expandHome('relative/path.json'), 'relative/path.json')
  assert.equal(expandHome('~other/file'), '~other/file')
  assert.equal(expandHome(''), '')
})

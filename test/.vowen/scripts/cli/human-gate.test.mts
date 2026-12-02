import assert from 'node:assert/strict'
import test from 'node:test'

import {
  approveGate,
  browserSessionGate,
  formatHumanGate,
  formatHumanGateQueue,
  ghAuthGate,
  npmAuthGate,
  pushGrantGate,
} from '../../../../.vowen/scripts/cli/human-gate.mts'

test('formatHumanGate renders optional position, mind, and agent lane fallbacks', () => {
  const full = formatHumanGate(
    {
      agentLane: 'say "continue"',
      humanLane: 'type `! echo hi`',
      mind: 'stay in sandbox',
      name: 'demo gate',
      need: 'need approval.',
      resumes: 'next step runs.',
    },
    { index: 2, total: 3 },
  )
  assert.deepEqual(full, [
    '🖐  HUMAN GATE — demo gate [2/3]',
    '  Need: need approval.',
    '  Mind: stay in sandbox',
    '  You: type `! echo hi`',
    '  Agent: say "continue"',
    '  Then: next step runs.',
  ])

  const withCustomUnavailable = formatHumanGate({
    agentLaneUnavailable: 'only humans may confirm.',
    humanLane: 'type YES',
    name: 'manual gate',
    need: 'human check required.',
    resumes: 'publish proceeds.',
  })
  assert.deepEqual(withCustomUnavailable, [
    '🖐  HUMAN GATE — manual gate',
    '  Need: human check required.',
    '  You: type YES',
    '  Agent: no agent lane — only humans may confirm.',
    '  Then: publish proceeds.',
  ])

  const withDefaultUnavailable = formatHumanGate(
    {
      humanLane: 'type OK',
      name: 'fallback gate',
      need: 'check needed.',
      resumes: 'continues.',
    },
    { index: 1 },
  )
  assert.equal(withDefaultUnavailable[0], '🖐  HUMAN GATE — fallback gate')
  assert.equal(
    withDefaultUnavailable[3],
    '  Agent: no agent lane — this step is human-only',
  )
})

test('formatHumanGateQueue handles empty, single, and multi-gate queues', () => {
  assert.deepEqual(formatHumanGateQueue([]), [])

  const gateA = npmAuthGate('/repo/a', 'npm publish resumes.')
  const gateB = ghAuthGate('/repo/b', 'release resumes.')

  const single = formatHumanGateQueue([gateA])
  assert.equal(single[0], '🖐  HUMAN GATE — npm auth [1/1]')
  assert.equal(single.includes(''), false)

  const multi = formatHumanGateQueue([gateA, gateB])
  assert.equal(multi[0], '🖐  HUMAN GATE — npm auth [1/2]')
  assert.equal(multi[6], '')
  assert.equal(multi[7], '🖐  HUMAN GATE — gh auth [2/2]')
})

test('canonical gate builders produce expected HumanGate fields', () => {
  const npmGate = npmAuthGate('/tmp/repo', 'publish continues.')
  assert.equal(npmGate.name, 'npm auth')
  assert.match(
    npmGate.humanLane,
    /cd \/tmp\/repo && node \.vowen\/scripts\/npm\/auth\/run\.mts login/,
  )
  assert.ok(npmGate.agentLane)
  assert.ok(npmGate.mind)
  assert.equal(npmGate.resumes, 'publish continues.')

  const ghGate = ghAuthGate('/tmp/repo', 'PR upload continues.')
  assert.equal(ghGate.name, 'gh auth')
  assert.match(ghGate.humanLane, /cd \/tmp\/repo && pnpm gh login/)
  assert.ok(ghGate.agentLane)
  assert.ok(ghGate.mind)
  assert.equal(ghGate.resumes, 'PR upload continues.')

  const pushGate = pushGrantGate(
    'ALLOW PUSH',
    'tag v1.0.0',
    'git push continues.',
  )
  assert.equal(pushGate.name, 'push grant')
  assert.equal(pushGate.need, 'tag v1.0.0 is queued behind a push guard.')
  assert.match(pushGate.humanLane, /^type exactly: .*ALLOW PUSH/)
  assert.equal(pushGate.agentLane, undefined)
  assert.equal(
    pushGate.agentLaneUnavailable,
    'phrases count only when you type them in a turn.',
  )
  assert.equal(pushGate.resumes, 'git push continues.')

  const approve = approveGate(
    'pnpm approve --otp 123',
    '/tmp/repo',
    'release finishes.',
  )
  assert.equal(approve.name, 'publish approve')
  assert.equal(
    approve.humanLane,
    'type `! pnpm approve --otp 123` from /tmp/repo',
  )
  assert.ok(approve.agentLane)
  assert.ok(approve.mind)
  assert.equal(approve.resumes, 'release finishes.')

  const browser = browserSessionGate(
    'login expired.',
    'sign in manually',
    'say "resume browse"',
    'checkout resumes.',
  )
  assert.deepEqual(browser, {
    agentLane: 'say "resume browse"',
    humanLane: 'sign in manually',
    mind: 'a challenge means pause, never retry.',
    name: 'browser session',
    need: 'login expired.',
    resumes: 'checkout resumes.',
  })
})

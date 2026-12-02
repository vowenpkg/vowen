import assert from 'node:assert/strict'
import test from 'node:test'

import { MCP_RECOMMENDATIONS } from '../../../../.vowen/scripts/mcp/recommendation-catalog.mts'

test('MCP_RECOMMENDATIONS contains expected entries and invariants', () => {
  assert.ok(MCP_RECOMMENDATIONS.length >= 13)

  const labels = new Set<string>()
  const serverNames = new Set<string>()

  for (const recommendation of MCP_RECOMMENDATIONS) {
    assert.equal(typeof recommendation.label, 'string')
    assert.ok(recommendation.label.length > 0)
    assert.ok(!labels.has(recommendation.label))
    labels.add(recommendation.label)

    assert.ok(Array.isArray(recommendation.binaries))
    assert.ok(Array.isArray(recommendation.hosts))
    assert.ok(Array.isArray(recommendation.pathMarkers))

    assert.ok(recommendation.payoff.length > 0)
    assert.ok(recommendation.serverNames.length > 0)
    assert.ok(recommendation.taskTerms.length > 0)
    assert.ok(recommendation.toolPrefixes.length > 0)

    for (const serverName of recommendation.serverNames) {
      assert.ok(!serverNames.has(serverName))
      serverNames.add(serverName)
    }

    for (const prefix of recommendation.toolPrefixes) {
      assert.ok(prefix.startsWith('mcp__'))
    }
  }

  for (const expectedLabel of [
    'Vowen',
    'Fallow',
    'Grafana',
    '1Password',
    'Browser',
    'Desktop',
    'FFF',
    'Linear',
    'Notion',
    'ReadMe',
    'Refero',
    'Sanity',
    'Slack',
  ]) {
    assert.ok(labels.has(expectedLabel))
  }
})

test('MCP_RECOMMENDATIONS captures specific metadata for specialized servers', () => {
  const byLabel = new Map(MCP_RECOMMENDATIONS.map(item => [item.label, item]))

  const onePassword = byLabel.get('1Password')
  assert.ok(onePassword)
  assert.deepEqual(onePassword.binaries, ['op'])
  assert.deepEqual(onePassword.hosts, ['1password.com'])
  assert.deepEqual(onePassword.pathMarkers, ['op://'])
  assert.deepEqual(onePassword.serverNames, ['vowen-1password'])

  const browser = byLabel.get('Browser')
  assert.ok(browser)
  assert.deepEqual(browser.serverNames, [
    'vowen-agent-browser',
    'vowen-browser',
  ])

  const desktop = byLabel.get('Desktop')
  assert.ok(desktop)
  assert.deepEqual(desktop.binaries, ['agent-desktop'])

  const slack = byLabel.get('Slack')
  assert.ok(slack)
  assert.deepEqual(slack.hosts, ['slack.com'])
  assert.deepEqual(slack.serverNames, ['vowen-slack', 'feet-slack'])
})

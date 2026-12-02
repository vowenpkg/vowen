import assert from 'node:assert/strict'
import test from 'node:test'

import {
  findBrewfileDrift,
  formatBrewfileDriftFinding,
} from '../../../../../.vowen/scripts/doctor/brewfile/gap.mts'
import { renderBrewfile } from '../../../../../.vowen/scripts/update/brew-parse.mts'

const SAMPLE_TOOLS = [
  { cask: false, explicit: true, name: 'gh' },
  { cask: true, explicit: true, name: 'docker' },
] as const

test('findBrewfileDrift reports unenrolled when brewfileContent is undefined', () => {
  const expected = renderBrewfile(SAMPLE_TOOLS, 14)
  const result = findBrewfileDrift({
    brewfileContent: undefined,
    discoveredTools: SAMPLE_TOOLS,
    soakDays: 14,
  })
  assert.deepEqual(result, {
    drifted: false,
    enrolled: false,
    expected,
  })
})

test('findBrewfileDrift detects matching vs drifted Brewfile when enrolled', () => {
  const expected = renderBrewfile(SAMPLE_TOOLS, 7)

  const matching = findBrewfileDrift({
    brewfileContent: expected,
    discoveredTools: SAMPLE_TOOLS,
    soakDays: 7,
  })
  assert.deepEqual(matching, {
    drifted: false,
    enrolled: true,
    expected,
  })

  const drifted = findBrewfileDrift({
    brewfileContent: `${expected}\nbrew "jq"\n`,
    discoveredTools: SAMPLE_TOOLS,
    soakDays: 7,
  })
  assert.deepEqual(drifted, {
    drifted: true,
    enrolled: true,
    expected,
  })
})

test('formatBrewfileDriftFinding returns fixable finding with regeneration command', () => {
  const expected = renderBrewfile(SAMPLE_TOOLS, 10)
  const finding = formatBrewfileDriftFinding({
    brewfilePath: '.config/repo/Brewfile',
    expected,
    soakDays: 10,
  })
  assert.equal(finding.fixable, true)
  assert.equal(finding.where, '.config/repo/Brewfile')
  assert.equal(
    finding.what,
    'Brewfile drifted from its .github brew install sites',
  )
  assert.match(finding.saw, /renderBrewfile\(\)/)
  assert.match(finding.wanted, /SOAK_DAYS/)
  assert.match(
    finding.fix,
    /node \.vowen\/scripts\/update\/brew\.mts --write-manifest --soak-days 10/,
  )
  assert.match(finding.fix, /doctor\.mts --fix/)
})

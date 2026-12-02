import assert from 'node:assert/strict'
import test from 'node:test'

import {
  bareDoubleDashMessage,
  describeManifestText,
  hasBareDoubleDash,
  helpRequest,
  helpText,
  isJsonRequested,
} from '../../../../.vowen/scripts/process/script-meta.mts'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/script-meta.mts'

const SAMPLE_META: ScriptMeta = {
  commandBoundary: '--exec',
  describe: 'Inspect sample process state.',
  heavyJob: 'test',
  help: 'Usage: pnpm run sample [--json]',
  json: 'result',
  passthroughArgs: false,
}

test('hasBareDoubleDash detects bare double-dash separator', () => {
  assert.equal(hasBareDoubleDash(['--json', '--', '--fix']), true)
  assert.equal(hasBareDoubleDash(['--json', '--fix']), false)
  assert.equal(hasBareDoubleDash([]), false)
})

test('bareDoubleDashMessage names the script and corrected invocation', () => {
  const message = bareDoubleDashMessage('prune:branch-backups')
  assert.match(message, /a bare `--` in the command line/)
  assert.match(message, /Where: the argv for prune:branch-backups\./)
  assert.match(message, /pnpm run prune:branch-backups --json/)
})

test('helpRequest prioritizes --describe over -h and --help', () => {
  assert.equal(helpRequest(['--help', '--describe']), 'describe')
  assert.equal(helpRequest(['-h', '--describe']), 'describe')
  assert.equal(helpRequest(['--describe']), 'describe')
  assert.equal(helpRequest(['-h']), 'help')
  assert.equal(helpRequest(['--help']), 'help')
  assert.equal(helpRequest(['--json']), undefined)
})

test('isJsonRequested checks for --json flag', () => {
  assert.equal(isJsonRequested(['--json']), true)
  assert.equal(isJsonRequested(['--describe', '--json']), true)
  assert.equal(isJsonRequested(['--help']), false)
})

test('helpText formats describe and help output', () => {
  assert.equal(
    helpText('describe', SAMPLE_META),
    'Inspect sample process state.',
  )
  assert.equal(
    helpText('help', SAMPLE_META),
    'Inspect sample process state.\n\nUsage: pnpm run sample [--json]',
  )
})

test('describeManifestText emits cli-describe JSON payload', () => {
  const parsed = JSON.parse(
    describeManifestText(SAMPLE_META, {
      name: 'vowen-sample',
      version: '1.2.3',
    }),
  ) as Record<string, unknown>

  assert.deepEqual(parsed, {
    $schema:
      'https://raw.githubusercontent.com/vowenpkg/vowen/main/schemas/cli-describe.schema.json',
    name: 'vowen-sample',
    version: '1.2.3',
    description: 'Inspect sample process state.',
  })
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSecrets,
  runCheckSecretsCli,
  scanSecretsText,
} from '../../../../packages/check/codify/check-secrets.mts'

test('scanSecretsText catches leaked credentials and ignores documented placeholders', () => {
  const placeholder = [
    `const example = "ghp_${'a'.repeat(36)}"`,
    `const fake = "AKIA${'0'.repeat(16)}"`,
  ].join('\n')
  assert.deepEqual(scanSecretsText('docs/ok.md', placeholder), [])

  const ghToken = ['ghp', '_9kLmNpQrStVwXyZ1234567890AbCdEfGhIjK'].join('')
  const ghuToken = ['ghu', '_9kLmNpQrStVwXyZ1234567890AbCdEfGhIjK'].join('')
  const ghrToken = ['ghr', '_9kLmNpQrStVwXyZ1234567890AbCdEfGhIjK'].join('')
  const npmToken = ['npm', '_9kLmNpQrStVwXyZ1234567890AbCdEfGhIjK'].join('')
  const awsKey = ['AKIA', 'IOSFODNN7REALKEY'].join('')
  const stripeKey = ['sk_live', '_51AbCdEfGhIjKlMnOpQrStUv'].join('')
  const anthropicKey = ['sk-ant-api03', '-AbCdEfGhIjKlMnOpQrStUvWx'].join('')
  const slackToken = ['xoxb', '-1234567890-AbCdEfGhIjKl'].join('')
  const slackHook = [
    'https://hooks.slack.com/services/',
    'T12345678/B12345678/AbCdEfGhIjKlMnOpQr',
  ].join('')
  const discordHook = [
    'https://discord.com/api/webhooks/',
    '123456789012345678/9kLmNpQrStVwXyZ12345678901234567890',
  ].join('')
  const googleKey = ['AIza', 'Sy9kLmNpQrStVwXyZ1234567890AbCdEfGh'].join('')
  const hfToken = ['hf_', '9kLmNpQrStVwXyZ1234567890AbCdEfGh'].join('')
  const doToken = ['dop_v1_', 'a'.repeat(32), 'b'.repeat(32)].join('')
  const glToken = ['glpat-', 'AbCdEfGhIjKlMnOpQrStUv'].join('')
  const pem = ['-----BEGIN ', 'PRIVATE KEY-----'].join('')

  const leaked = [
    `const a = "${ghToken}"`,
    `const a2 = "${ghuToken}"`,
    `const a3 = "${ghrToken}"`,
    `const b = "${npmToken}"`,
    `const c = "${awsKey}"`,
    `const d = "${stripeKey}"`,
    `const e = "${anthropicKey}"`,
    `const f = "${slackToken}"`,
    `const g = "${slackHook}"`,
    `const h = "${discordHook}"`,
    `const i = "${googleKey}"`,
    `const j = "${hfToken}"`,
    `const k = "${doToken}"`,
    `const l = "${glToken}"`,
    pem,
  ].join('\n')
  assert.deepEqual(
    scanSecretsText('src/leak.mts', leaked).map(v => v.rule),
    [
      'secret-github-token',
      'secret-github-token',
      'secret-github-token',
      'secret-npm-token',
      'secret-aws-key',
      'secret-stripe-key',
      'secret-anthropic-key',
      'secret-slack-token',
      'secret-slack-webhook',
      'secret-discord-webhook',
      'secret-google-api-key',
      'secret-huggingface-token',
      'secret-digitalocean-token',
      'secret-gitlab-token',
      'secret-pem-private-key',
    ],
  )
})

test('checkSecrets scans repo roots and passes cleanly on live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-secrets-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export const token = process.env.TOKEN\n')
    assert.equal(checkSecrets(root).ok, true)
    assert.equal(runCheckSecretsCli([], root), 0)
    assert.equal(runCheckSecretsCli(['--json'], root), 0)

    const realLookingKey = ['AKIA', 'IOSFODNN7REALKEY'].join('')
    writeFileSync(path.join(root, 'src/bad.mts'), `export const k = "${realLookingKey}"\n`)
    assert.equal(runCheckSecretsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-secrets.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkSecrets()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.ok(live.scannedFiles > 0)
})

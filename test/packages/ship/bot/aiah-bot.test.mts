import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'

import {
  formatProofCommentBadge,
  parseInferenceProof,
} from '../../../../packages/ship/scripts/bot/_helpers.mts'
import { validateBotConfig } from '../../../../packages/ship/scripts/bot/config.mts'
import { runBotE2e } from '../../../../packages/ship/scripts/bot/e2e.mts'
import { parseBotCommand } from '../../../../packages/ship/scripts/bot/grammar.mts'
import { buildScrubbedCheckEnv } from '../../../../packages/ship/scripts/bot/run-check.mts'

const WORKFLOW_URL = new URL(
  '../../../../packages/ship/github/workflows/aiah-bot.yml',
  import.meta.url,
)
const CONFIG_TEMPLATE_URL = new URL(
  '../../../../packages/ship/scripts/bot/aiah-bot.config.template.json',
  import.meta.url,
)

test('aiah-bot.yml template is valid YAML, uses SHA-pinned actions, and passes bash -n', () => {
  const source = readFileSync(WORKFLOW_URL, 'utf8')
  const parsed = parse(source) as {
    jobs: Record<
      string,
      { steps: Array<{ name?: string; uses?: string; run?: string }> }
    >
  }
  assert.ok(parsed.jobs['gate'])
  assert.ok(parsed.jobs['checks'])
  assert.ok(parsed.jobs['reply'])

  for (const [jobName, job] of Object.entries(parsed.jobs)) {
    for (const step of job.steps) {
      if (step.uses && !step.uses.startsWith('./')) {
        assert.match(
          step.uses,
          /@[0-9a-f]{40}\b/,
          `External action in ${jobName} must be SHA-pinned: ${step.uses}`,
        )
      }
      if (step.run) {
        const res = spawnSync('bash', ['-n'], {
          input: step.run,
          encoding: 'utf8',
        })
        assert.equal(
          res.status,
          0,
          `${jobName}/${step.name ?? '<unnamed>'}: ${res.stderr}`,
        )
      }
    }
  }
})

test('aiah-bot standalone config template, grammar, proof badge, env scrub, and e2e dry-run work', async () => {
  const rawCfg = JSON.parse(
    readFileSync(CONFIG_TEMPLATE_URL, 'utf8'),
  ) as unknown
  const config = validateBotConfig(rawCfg)
  assert.equal(config.trigger.command, '/aiah')
  assert.ok(config.checks.allowed['lint'])

  const parsed = parseBotCommand('/aiah run lint', config)
  assert.ok(parsed)
  assert.equal(parsed.kind, 'run')
  if (parsed.kind === 'run') {
    assert.equal(parsed.check.name, 'lint')
  }

  const scrubbed = buildScrubbedCheckEnv({
    PATH: '/usr/bin',
    GITHUB_TOKEN: 'secret-token',
    GH_TOKEN: 'secret-gh',
    OPENAI_API_KEY: 'sk-123',
  })
  assert.equal(scrubbed['PATH'], '/usr/bin')
  assert.equal(scrubbed['GITHUB_TOKEN'], undefined)
  assert.equal(scrubbed['GH_TOKEN'], undefined)
  assert.equal(scrubbed['OPENAI_API_KEY'], undefined)

  const proof = parseInferenceProof(
    `v=1;receipt=${'a'.repeat(64)};model=${'b'.repeat(12)};elf=${'c'.repeat(12)};isa=avx512-vnni;ulp=0`,
  )
  assert.ok(proof)
  assert.match(formatProofCommentBadge(proof), /0-ULP verified/)

  const dryRun = await runBotE2e({ dryRun: true, repo: 'vowenpkg/example' })
  assert.equal(dryRun.ok, true)
  assert.equal(dryRun.dryRun, true)
  assert.equal(dryRun.repo, 'vowenpkg/example')
  assert.equal(dryRun.command, '/aiah run lint')

  const defaultDryRun = await runBotE2e({ dryRun: true })
  assert.equal(defaultDryRun.repo, 'owner/repo')
  assert.equal(defaultDryRun.command, '/aiah run lint')

  const e2ePath = new URL(
    '../../../../packages/ship/scripts/bot/e2e.mts',
    import.meta.url,
  ).pathname
  const descRes = spawnSync(
    process.execPath,
    [e2ePath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(descRes.status, 0, descRes.stderr)
  const descPayload = JSON.parse(descRes.stdout) as {
    name: string
    version: string
    description: string
  }
  assert.equal(descPayload.name, 'e2e.mts')
  assert.ok(descPayload.description.length > 10)

  for (const removedFlag of [
    ['--repo', 'a/b'],
    ['--base', 'dev'],
    ['--timeout', '30'],
  ]) {
    const rejected = spawnSync(process.execPath, [e2ePath, ...removedFlag], {
      encoding: 'utf8',
    })
    assert.notEqual(
      rejected.status,
      0,
      `Expected ${removedFlag[0]} to be rejected`,
    )
  }
})

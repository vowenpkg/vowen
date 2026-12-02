import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'

import {
  buildActionsRegistry,
  routeIntent,
} from '../../../../../packages/check/codify/route.mts'
import { REPO_ROOT } from '../../../../../packages/check/codify/runtime.mts'

const NODE_SEC_DIR = path.join(REPO_ROOT, 'scripts/update/node/security')

test('node-security-bot.yml is in exact byte lockstep between .github and packages/ship', () => {
  const live = readFileSync(
    path.join(REPO_ROOT, '.github/workflows/node-security-bot.yml'),
    'utf8',
  )
  const template = readFileSync(
    path.join(
      REPO_ROOT,
      'packages/ship/github/workflows/node-security-bot.yml',
    ),
    'utf8',
  )
  assert.equal(live, template)

  const parsed = parse(live) as {
    jobs: {
      'node-security-bot': {
        steps: Array<{
          id?: string
          if?: string
          run?: string
          uses?: string
        }>
      }
    }
  }
  const steps = parsed.jobs['node-security-bot'].steps
  for (const step of steps) {
    assert.doesNotMatch(
      step.if ?? '',
      /\bsecrets\./u,
      'GitHub Actions forbids secrets.* inside step-level if: expressions',
    )
  }
  const checkStep = steps.find(s => s.id === 'pr_app_check')
  const mintStep = steps.find(s => s.id === 'pr_app')
  assert.ok(checkStep?.run, 'expected pr_app_check step')
  assert.equal(mintStep?.if, "steps.pr_app_check.outputs.enabled == 'true'")

  const syntax = spawnSync('bash', ['-n'], {
    input: checkStep.run,
    encoding: 'utf8',
  })
  assert.equal(syntax.status, 0, syntax.stderr)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-node-sec-wf-'))
  try {
    const outFile = path.join(dir, 'github_output.txt')
    const runCheck = (envVars: Record<string, string>): string => {
      writeFileSync(outFile, '', 'utf8')
      const res = spawnSync('bash', ['-euo', 'pipefail', '-c', checkStep.run!], {
        env: { ...process.env, GITHUB_OUTPUT: outFile, ...envVars },
        encoding: 'utf8',
      })
      assert.equal(res.status, 0, res.stderr)
      return readFileSync(outFile, 'utf8').trim()
    }
    assert.equal(
      runCheck({ CLIENT_ID: 'Iv1.test', PRIVATE_KEY: 'pem-body' }),
      'enabled=true',
    )
    assert.equal(runCheck({ CLIENT_ID: '', PRIVATE_KEY: 'pem-body' }), 'enabled=false')
    assert.equal(runCheck({ CLIENT_ID: 'Iv1.test', PRIVATE_KEY: '' }), 'enabled=false')
    assert.equal(runCheck({ CLIENT_ID: '', PRIVATE_KEY: '' }), 'enabled=false')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every node-security .mts module stays within the 500-line soft cap', () => {
  const files = readdirSync(NODE_SEC_DIR).filter(f => f.endsWith('.mts'))
  assert.ok(files.length >= 6)
  for (const file of files) {
    const lines = readFileSync(path.join(NODE_SEC_DIR, file), 'utf8').split(
      '\n',
    ).length
    assert.ok(lines <= 500, `${file} has ${lines} lines (> 500)`)
  }
})

test('node-security CLIs respond to --describe --json and routeIntent ranks them #1', () => {
  for (const cli of ['check.mts', 'apply.mts', 'bot.mts']) {
    const abs = path.join(NODE_SEC_DIR, cli)
    assert.ok(existsSync(abs))
    const res = spawnSync(process.execPath, [abs, '--describe'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.ok(res.stdout.trim().length > 0)
  }

  const registry = buildActionsRegistry(REPO_ROOT)
  assert.equal(
    routeIntent(registry, 'check node security releases')[0]?.command,
    'node scripts/update/node/security/check.mts',
  )
  assert.equal(
    routeIntent(registry, 'update node versions in workflows')[0]?.command,
    'node scripts/update/node/security/apply.mts',
  )
  assert.equal(
    routeIntent(registry, 'run node security release bot')[0]?.command,
    'node scripts/update/node/security/bot.mts',
  )
})

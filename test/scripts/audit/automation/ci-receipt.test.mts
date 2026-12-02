import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test(
  'a successful workflow alone cannot prove the runtime came from cache',
  { skip: process.platform === 'win32' },
  t => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-receipt-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const gh = join(dir, 'gh')
    writeFileSync(
      gh,
      `#!/usr/bin/env node
const args=process.argv.slice(2)
if(args.includes('.sha')) console.log('d'.repeat(40))
else if(args.includes('--slurp'))console.log(JSON.stringify([{workflow_runs:[{id:1,name:'CI',conclusion:'success',status:process.env.RUN_STATUS??'completed'}]}]))
else if(args.includes('--log'))console.log(process.env.CACHE_LOG)
else console.log(JSON.stringify([{name:'build',url:'https://github/run/1',conclusion:process.env.JOB_CONCLUSION??'success',steps:[{name:'Build and verify the complete Aiah runtime',conclusion:process.env.BUILD_STEP??'skipped'}]}]))
`,
      { mode: 0o755 },
    )
    function receipt(
      log: string,
      workflow = 'CI',
      waitSeconds = 0,
      jobConclusion = 'success',
      runStatus = 'completed',
      buildStep = 'skipped',
    ) {
      const run = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              '../../../../scripts/audit/automation/ci-receipt.mts',
              import.meta.url,
            ),
          ),
          '--repo',
          'example/demo',
          '--sha',
          'ddddddd',
          '--workflow',
          workflow,
          '--wait-seconds',
          String(waitSeconds),
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: dir + delimiter + process.env.PATH,
            CACHE_LOG: log,
            JOB_CONCLUSION: jobConclusion,
            RUN_STATUS: runStatus,
            BUILD_STEP: buildStep,
          },
        },
      )
      assert.equal(run.stderr, '')
      return { status: run.status, data: JSON.parse(run.stdout) }
    }
    assert.equal(
      receipt('job passed').data.runs[0].runtimeBuild,
      'indeterminate',
    )
    assert.equal(
      receipt('Cache restored from key: aiah-runtime-fixture').data.runs[0]
        .runtimeBuild,
      'restored',
    )
    assert.equal(
      receipt('Cache not found for key: aiah-runtime-fixture').data.runs[0]
        .cache,
      'miss',
    )
    assert.deepEqual(receipt('', 'CI', 1, 'failure').data.runs[0].failedJobs, [
      { name: 'build', url: 'https://github/run/1' },
    ])
    assert.equal(
      receipt('', 'CI', 0, 'success', 'completed', 'success').data.runs[0]
        .runtimeBuild,
      'rebuilt',
    )
    assert.equal(receipt('', 'CI', 0.05, 'success', 'in_progress').status, 0)
    const script = fileURLToPath(
      new URL(
        '../../../../scripts/audit/automation/ci-receipt.mts',
        import.meta.url,
      ),
    )
    const invalidWait = spawnSync(
      process.execPath,
      [
        script,
        '--repo',
        'example/demo',
        '--sha',
        'ddddddd',
        '--wait-seconds=-1',
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: dir + delimiter + process.env.PATH },
      },
    )
    assert.notEqual(invalidWait.status, 0)
    assert.match(invalidWait.stderr, /Expected nonnegative --wait-seconds/)
    const missing = receipt('', 'Release')
    assert.equal(missing.status, 1)
    assert.deepEqual(missing.data.missing, ['Release'])
  },
)

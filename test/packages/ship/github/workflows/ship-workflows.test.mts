import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

const workflows = [
  {
    name: 'publish-npm.yml',
    url: new URL(
      '../../../../../packages/ship/github/workflows/publish-npm.yml',
      import.meta.url,
    ),
    toolchainJobs: ['stage', 'publish'],
    nodeOnlyJobs: [],
    appTokenSteps: 0,
  },
  {
    name: 'release-github.yml',
    url: new URL(
      '../../../../../packages/ship/github/workflows/release-github.yml',
      import.meta.url,
    ),
    toolchainJobs: ['release'],
    nodeOnlyJobs: ['publish'],
    appTokenSteps: 1,
  },
  {
    name: 'publish-brew.yml',
    url: new URL(
      '../../../../../packages/ship/github/workflows/publish-brew.yml',
      import.meta.url,
    ),
    toolchainJobs: [],
    nodeOnlyJobs: ['publish'],
    appTokenSteps: 2,
  },
] as const

function runStepInDir(
  runScript: string,
  files: Record<string, string>,
): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'vowen-ship-wf-'))
  try {
    for (const [rel, content] of Object.entries(files)) {
      writeFileSync(join(dir, rel), content, 'utf8')
    }
    const outputFile = join(dir, 'github_output.txt')
    writeFileSync(outputFile, '', 'utf8')
    const res = spawnSync('bash', ['-euo', 'pipefail', '-c', runScript], {
      cwd: dir,
      env: { ...process.env, GITHUB_OUTPUT: outputFile },
      encoding: 'utf8',
    })
    assert.equal(
      res.status,
      0,
      `step failed (${res.status}): ${res.stderr || res.stdout}`,
    )
    const out: Record<string, string> = {}
    for (const line of readFileSync(outputFile, 'utf8').split(/\r?\n/)) {
      if (!line) {
        continue
      }
      const idx = line.indexOf('=')
      if (idx !== -1) {
        out[line.slice(0, idx)] = line.slice(idx + 1)
      }
    }
    return out
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

for (const entry of workflows) {
  const source = readFileSync(entry.url, 'utf8')
  const parsed = parse(source)

  test(`${entry.name}: valid YAML, no hardcoded node 22, valid bash syntax`, () => {
    assert.doesNotMatch(source, /node-version:\s*['"]?22['"]?/)
    for (const [jobName, job] of Object.entries(
      parsed.jobs as Record<
        string,
        { steps: Array<{ name?: string; run?: string }> }
      >,
    )) {
      for (const step of job.steps) {
        if (!step.run) {
          continue
        }
        const check = spawnSync('bash', ['-n'], {
          input: step.run,
          encoding: 'utf8',
        })
        assert.equal(
          check.status,
          0,
          `${entry.name} ${jobName}/${step.name ?? '<unnamed>'}: ${check.stderr}`,
        )
      }
    }
  })

  for (const jobName of entry.toolchainJobs) {
    test(`${entry.name} (${jobName}): resolves Node and pnpm across repo layouts`, () => {
      const steps = parsed.jobs[jobName].steps as Array<{
        id?: string
        uses?: string
        with?: Record<string, unknown>
        run?: string
      }>
      const toolchainStep = steps.find(s => s.id === 'toolchain')
      assert.ok(toolchainStep?.run, 'expected toolchain resolution step')
      const pnpmStep = steps.find(s => s.uses?.startsWith('pnpm/action-setup@'))
      assert.equal(
        pnpmStep?.uses,
        'pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115',
      )
      assert.equal(
        pnpmStep?.with?.version,
        '${{ steps.toolchain.outputs.pnpm }}',
      )
      const nodeStep = steps.find(s =>
        s.uses?.startsWith('actions/setup-node@'),
      )
      assert.equal(
        nodeStep?.with?.['node-version'],
        '${{ steps.toolchain.outputs.node }}',
      )

      // 1. Aiah-style: .node-version + devEngines.packageManager array, no packageManager
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          '.node-version': '27.0.0-alpha.0.2.0\n',
          'package.json': JSON.stringify({
            engines: { node: '>=24', pnpm: '>=12.12.0' },
            devEngines: {
              packageManager: [
                { name: 'npm', version: '>=12.2.0' },
                { name: 'pnpm', version: '>=12.12.0' },
              ],
            },
          }),
        }),
        { node: '27.0.0-alpha.0.2.0', pnpm: '12.12.0' },
      )

      // 2. Repo with packageManager field (and type: module): pnpm output must be empty so pnpm/action-setup does not conflict
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({
            type: 'module',
            packageManager: 'pnpm@10.20.0+sha512.abc',
            engines: { node: '>=24' },
          }),
        }),
        { node: '>=24', pnpm: '' },
      )

      // 3. Bounded & OR semver ranges (ascending and descending) in devEngines.packageManager (object form)
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          '.nvmrc': '# comment\n\n24.12.0\n',
          'package.json': JSON.stringify({
            devEngines: {
              packageManager: {
                name: 'pnpm',
                version: '^10.0.0 || >=12.25.1 <13',
              },
            },
          }),
        }),
        { node: '24.12.0', pnpm: '12.25.1' },
      )
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({
            devEngines: {
              runtime: { name: 'node', version: '>=24.12.0' },
              packageManager: {
                name: 'pnpm',
                version: '>=12.25.1 <13 || ^10.0.0',
              },
            },
          }),
        }),
        { node: '>=24.12.0', pnpm: '12.25.1' },
      )

      // 4. Upper-bound-only semver constraints: exclusive <N must never install N; inclusive <=X installs X
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({
            engines: { pnpm: '<13' },
          }),
        }),
        { node: '24', pnpm: '12' },
      )
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({
            engines: { pnpm: '<13.0.0-alpha.1' },
          }),
        }),
        { node: '24', pnpm: '12' },
      )
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({
            engines: { pnpm: '<=12.12.0' },
          }),
        }),
        { node: '24', pnpm: '12.12.0' },
      )

      // 5. Minimal repo with no version files or fields: defaults to Node 24 + pnpm 12
      assert.deepEqual(runStepInDir(toolchainStep.run, {}), {
        node: '24',
        pnpm: '12',
      })
    })
  }

  for (const jobName of entry.nodeOnlyJobs) {
    test(`${entry.name} (${jobName}): resolves Node version for publish job`, () => {
      const steps = parsed.jobs[jobName].steps as Array<{
        id?: string
        uses?: string
        with?: Record<string, unknown>
        run?: string
      }>
      const toolchainStep = steps.find(s => s.id === 'toolchain')
      assert.ok(toolchainStep?.run, 'expected Node resolution step')
      const nodeStep = steps.find(s =>
        s.uses?.startsWith('actions/setup-node@'),
      )
      assert.equal(
        nodeStep?.with?.['node-version'],
        '${{ steps.toolchain.outputs.node }}',
      )

      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          '.node-version': '27.0.0-alpha.0.2.0\n',
        }),
        { node: '27.0.0-alpha.0.2.0' },
      )
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({ engines: { node: '>=24' } }),
        }),
        { node: '>=24' },
      )
      assert.deepEqual(
        runStepInDir(toolchainStep.run, {
          'package.json': JSON.stringify({
            devEngines: { runtime: { name: 'node', version: '>=24.12.0' } },
          }),
        }),
        { node: '>=24.12.0' },
      )
      assert.deepEqual(runStepInDir(toolchainStep.run, {}), { node: '24' })

      const appSteps = steps.filter(s =>
        s.uses?.startsWith('actions/create-github-app-token@'),
      ) as Array<{
        id?: string
        if?: string
        uses?: string
        with?: Record<string, unknown>
      }>
      assert.equal(appSteps.length, entry.appTokenSteps)
      for (const appStep of appSteps) {
        assert.equal(
          appStep.uses,
          'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc',
        )
        assert.ok(appStep.with?.['client-id'])
        assert.ok(appStep.with?.['private-key'])
      }
      if (entry.name === 'release-github.yml') {
        assert.ok(
          appSteps[0]?.if?.includes("vars.VOWEN_RELEASE_CLIENT_ID != ''"),
        )
      } else if (entry.name === 'publish-brew.yml') {
        assert.deepEqual(
          appSteps.map(s => s.id),
          ['tap_pr_app', 'tap_release_app'],
        )
        assert.ok(appSteps[0]?.if?.includes("inputs.mode == 'pr'"))
        assert.ok(appSteps[1]?.if?.includes("inputs.mode == 'push'"))
      }
    })
  }
}

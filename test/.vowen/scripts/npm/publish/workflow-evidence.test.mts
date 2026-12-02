import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import {
  readPublishStageEvidence,
  readPublishStagesEvidence,
} from '../../../../../.vowen/scripts/npm/publish/workflow-evidence.mts'
import type { runCapture } from '../../../../../.vowen/scripts/registry/shared.mts'

const REPO = 'vowen-org/vowen'
const RUN_ID = 42
const HEAD_SHA = 'a'.repeat(40)
const SOURCE_SHA = 'b'.repeat(40)
const STAGE_ID_1 = '11111111-1111-4111-8111-111111111111'
const STAGE_ID_2 = '22222222-2222-4222-8222-222222222222'
const SHA1_1 = 'c'.repeat(40)
const SHA1_2 = 'd'.repeat(40)
const SHA512_1 = `${'A'.repeat(86)}==`
const SHA512_2 = `${'B'.repeat(86)}==`

function makeJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: REPO,
    taskName: 'Vowen publish',
    coordinatorId: '33333333-3333-4333-8333-333333333333',
    specHash: 'e'.repeat(64),
    ref: 'main',
    baselineRunIds: [1],
    dispatchRunId: RUN_ID,
    distTag: 'latest',
    packageName: 'vowen',
    targetVersion: '1.2.3',
    ...overrides,
  }
}

function makeRunPayload(
  overrides: Partial<{
    id: unknown
    event: unknown
    status: unknown
    conclusion: unknown
    run_attempt: unknown
    head_sha: unknown
  }> = {},
): string {
  return JSON.stringify({
    id: RUN_ID,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    head_sha: HEAD_SHA,
    ...overrides,
  })
}

function makeStageLogs(options: {
  announcements?: string[]
  sourceLines?: string[]
}): string {
  return [
    ...(options.announcements ?? []),
    ...(options.sourceLines ?? []),
  ].join('\n')
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-workflow-evidence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

test('readPublishStageEvidence rejects invalid or unsuccessful workflow run responses', async () => {
  const baseConfig = {
    cwd: '/tmp/unused',
    repository: REPO,
    runId: RUN_ID,
    packageName: 'vowen',
  }

  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async () => ({
        code: 0,
        stdout: 'not-json',
        stderr: '',
      })) as typeof runCapture),
    /Could not verify successful publish workflow attempt\./,
  )

  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async () => ({
        code: 1,
        stdout: makeRunPayload(),
        stderr: 'err',
      })) as typeof runCapture),
    /Publish workflow run is not a verified successful attempt\./,
  )

  for (const bad of [
    null,
    { id: 99 },
    { event: 'push' },
    { status: 'in_progress' },
    { conclusion: 'failure' },
    { run_attempt: 0 },
    { run_attempt: 1.5 },
    { head_sha: 'short' },
  ]) {
    await assert.rejects(
      () =>
        readPublishStageEvidence(baseConfig, makeJournal(), (async () => ({
          code: 0,
          stdout: bad === null ? 'null' : makeRunPayload(bad),
          stderr: '',
        })) as typeof runCapture),
      /Publish workflow run is not a verified successful attempt\./,
    )
  }

  await assert.rejects(
    () =>
      readPublishStageEvidence(
        { ...baseConfig, expectedRunAttempt: 2 },
        makeJournal(),
        (async () => ({
          code: 0,
          stdout: makeRunPayload({ run_attempt: 1 }),
          stderr: '',
        })) as typeof runCapture,
      ),
    /Publish run attempt differs from the saved continuation\./,
  )
})

test('readPublishStageEvidence returns cached evidence without fetching logs', async () => {
  const calls: string[][] = []
  const result = await readPublishStageEvidence(
    {
      cwd: '/tmp/unused',
      repository: REPO,
      runId: RUN_ID,
      expectedRunAttempt: 2,
      packageName: 'vowen',
    },
    makeJournal({
      publishSourceRunAttempt: 2,
      stageId: STAGE_ID_1,
      sourceSha: SOURCE_SHA,
      targetVersion: '1.2.3',
    }),
    (async (_cmd, args) => {
      calls.push([...args])
      return {
        code: 0,
        stdout: makeRunPayload({ run_attempt: 2 }),
        stderr: '',
      }
    }) as typeof runCapture,
  )

  assert.equal(calls.length, 1)
  assert.deepEqual(result, {
    kind: 'stage',
    runAttempt: 2,
    sourceSha: SOURCE_SHA,
    stage: {
      stageId: STAGE_ID_1,
      name: 'vowen',
      version: '1.2.3',
    },
  })
})

test('readPublishStageEvidence handles pending PR, log errors, and announcement mismatches', async () => {
  const baseConfig = {
    cwd: '/tmp/unused',
    repository: REPO,
    runId: RUN_ID,
    packageName: 'vowen',
  }

  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return { code: 1, stdout: '', stderr: 'no logs' }
      }) as typeof runCapture),
    /Could not read the successful publish workflow logs\./,
  )

  const prUrl = `https://github.com/${REPO}/pull/123`
  const prResult = await readPublishStageEvidence(
    baseConfig,
    makeJournal(),
    (async (_cmd, args) => {
      if (args[0] === 'api') {
        return { code: 0, stdout: makeRunPayload(), stderr: '' }
      }
      return {
        code: 0,
        stdout: `2026-01-01 [publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${prUrl}`,
        stderr: '',
      }
    }) as typeof runCapture,
  )
  assert.deepEqual(prResult, { kind: 'pending-pull-request', url: prUrl })

  // PR URL from a different repository is ignored and fails announcement check.
  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return {
          code: 0,
          stdout:
            '[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: https://github.com/other/repo/pull/123',
          stderr: '',
        }
      }) as typeof runCapture),
    /Expected one staged vowen package in workflow 42; saw 0\./,
  )

  // Two PR URLs are ambiguous and rejected.
  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return {
          code: 0,
          stdout: [
            `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${prUrl}`,
            `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${prUrl}`,
          ].join('\n'),
          stderr: '',
        }
      }) as typeof runCapture),
    /Expected one staged vowen package in workflow 42; saw 0\./,
  )

  // Multiple staged announcements
  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return {
          code: 0,
          stdout: makeStageLogs({
            announcements: [
              `+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`,
              `+ other@1.2.3 (staged with id ${STAGE_ID_2})`,
            ],
          }),
          stderr: '',
        }
      }) as typeof runCapture),
    /Expected one staged vowen package in workflow 42; saw 2\./,
  )

  // Wrong package name
  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return {
          code: 0,
          stdout: makeStageLogs({
            announcements: [`+ other@1.2.3 (staged with id ${STAGE_ID_1})`],
          }),
          stderr: '',
        }
      }) as typeof runCapture),
    /Workflow staged other; expected only vowen\./,
  )
})

test('readPublishStageEvidence resolves short, full, and prepared source SHAs and validates journal identity', async () => {
  const baseConfig = {
    cwd: '/tmp/unused',
    repository: REPO,
    runId: RUN_ID,
    packageName: 'vowen',
  }

  // Short prefix resolved via gh api commits/<prefix>
  const shortResult = await readPublishStageEvidence(
    baseConfig,
    makeJournal(),
    (async (_cmd, args) => {
      if (args[0] === 'api' && args[1]?.includes('/actions/runs/')) {
        return { code: 0, stdout: makeRunPayload(), stderr: '' }
      }
      if (args[0] === 'run') {
        return {
          code: 0,
          stdout: makeStageLogs({
            announcements: [`+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`],
            sourceLines: [
              `[bump] committed ${SOURCE_SHA.slice(0, 7)} via the release App.`,
            ],
          }),
          stderr: '',
        }
      }
      if (args[0] === 'api' && args[1]?.includes('/commits/')) {
        return { code: 0, stdout: `${SOURCE_SHA}\n`, stderr: '' }
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    }) as typeof runCapture,
  )
  assert.deepEqual(shortResult, {
    kind: 'stage',
    runAttempt: 1,
    sourceSha: SOURCE_SHA,
    stage: { stageId: STAGE_ID_1, name: 'vowen', version: '1.2.3' },
  })

  // Failed short prefix resolution
  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api' && args[1]?.includes('/actions/runs/')) {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        if (args[0] === 'run') {
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [`+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`],
              sourceLines: [`[bump] committed bbbbbbb via the release App.`],
            }),
            stderr: '',
          }
        }
        return { code: 0, stdout: `${'f'.repeat(40)}\n`, stderr: '' }
      }) as typeof runCapture),
    /Could not resolve the release source commit to its full SHA\./,
  )

  // Prepared release matching runHead and immutable tag
  const preparedResult = await readPublishStageEvidence(
    baseConfig,
    makeJournal({ stageId: STAGE_ID_1, targetVersion: '1.2.3' }),
    (async (_cmd, args) => {
      if (args[0] === 'api' && args[1]?.includes('/actions/runs/')) {
        return { code: 0, stdout: makeRunPayload(), stderr: '' }
      }
      if (args[0] === 'run') {
        return {
          code: 0,
          stdout: makeStageLogs({
            announcements: [`+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`],
            sourceLines: [
              'Bump already applied: releasing prepared version 1.2.3.',
              `[release-branch] opened npm-publish-v1.2.3 at ${HEAD_SHA}.`,
            ],
          }),
          stderr: '',
        }
      }
      if (args[0] === 'api' && args[1]?.includes('/git/ref/tags/v1.2.3')) {
        return { code: 0, stdout: `${HEAD_SHA}\n`, stderr: '' }
      }
      throw new Error(`Unexpected gh call: ${args.join(' ')}`)
    }) as typeof runCapture,
  )
  assert.equal(preparedResult.kind, 'stage')
  assert.equal(preparedResult.sourceSha, HEAD_SHA)

  // Prepared release with mismatched tag SHA
  await assert.rejects(
    () =>
      readPublishStageEvidence(baseConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api' && args[1]?.includes('/actions/runs/')) {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        if (args[0] === 'run') {
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [`+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`],
              sourceLines: [
                'Bump already applied: releasing prepared version 1.2.3.',
                `[release-branch] opened npm-publish-v1.2.3 at ${HEAD_SHA}.`,
              ],
            }),
            stderr: '',
          }
        }
        return { code: 0, stdout: `${SOURCE_SHA}\n`, stderr: '' }
      }) as typeof runCapture),
    /Prepared release source does not match its immutable version tag\./,
  )

  // Persisted stage identity mismatch
  await assert.rejects(
    () =>
      readPublishStageEvidence(
        baseConfig,
        makeJournal({
          stageId: STAGE_ID_1,
          targetVersion: '1.2.3',
          sourceSha: HEAD_SHA,
        }),
        (async (_cmd, args) => {
          if (args[0] === 'api' && args[1]?.includes('/actions/runs/')) {
            return { code: 0, stdout: makeRunPayload(), stderr: '' }
          }
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [`+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`],
              sourceLines: [
                `[bump] resuming reserved vowen from ${SOURCE_SHA}.`,
              ],
            }),
            stderr: '',
          }
        }) as typeof runCapture,
      ),
    /Workflow stage differs from the persisted stage identity\./,
  )
})

test('readPublishStagesEvidence handles single and multi workspace layouts, cycles, ordering, and error paths', async t => {
  // Single layout with pending pull request and active stage checks
  const singleDir = makeTempDir(t)
  writeJson(path.join(singleDir, 'package.json'), {
    name: 'vowen',
    version: '1.2.3',
  })

  const singleConfig = {
    cwd: singleDir,
    repository: REPO,
    runId: RUN_ID,
    packageName: 'vowen',
  }

  // Run attempt mismatch
  await assert.rejects(
    () =>
      readPublishStagesEvidence(
        { ...singleConfig, expectedRunAttempt: 3 },
        makeJournal(),
        (async () => ({
          code: 0,
          stdout: makeRunPayload({ run_attempt: 1 }),
          stderr: '',
        })) as typeof runCapture,
      ),
    /Publish run attempt differs from the saved continuation\./,
  )

  // Log read failure
  await assert.rejects(
    () =>
      readPublishStagesEvidence(singleConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return { code: 1, stdout: '', stderr: 'fail' }
      }) as typeof runCapture),
    /Could not read the successful publish workflow logs\./,
  )

  // Pending PR
  const prUrl = `https://github.com/${REPO}/pull/99`
  const prRes = await readPublishStagesEvidence(
    singleConfig,
    makeJournal(),
    (async (_cmd, args) => {
      if (args[0] === 'api') {
        return { code: 0, stdout: makeRunPayload(), stderr: '' }
      }
      return {
        code: 0,
        stdout: `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${prUrl}`,
        stderr: '',
      }
    }) as typeof runCapture,
  )
  assert.deepEqual(prRes, { kind: 'pending-pull-request', url: prUrl })

  // No announcements and no PR URL
  await assert.rejects(
    () =>
      readPublishStagesEvidence(singleConfig, makeJournal(), (async (
        _cmd,
        args,
      ) => {
        if (args[0] === 'api') {
          return { code: 0, stdout: makeRunPayload(), stderr: '' }
        }
        return { code: 0, stdout: 'nothing here', stderr: '' }
      }) as typeof runCapture),
    /Publish workflow staged no packages; wanted every declared package: vowen\./,
  )

  // Single layout success
  const singleSuccess = await readPublishStagesEvidence(
    singleConfig,
    makeJournal(),
    (async (_cmd, args) => {
      if (args[0] === 'api') {
        return { code: 0, stdout: makeRunPayload(), stderr: '' }
      }
      return {
        code: 0,
        stdout: makeStageLogs({
          announcements: [`+ vowen@1.2.3 (staged with id ${STAGE_ID_1})`],
          sourceLines: [`[bump] committed ${SOURCE_SHA} via the release App.`],
        }),
        stderr: '',
      }
    }) as typeof runCapture,
  )
  assert.deepEqual(singleSuccess, {
    kind: 'stages',
    runAttempt: 1,
    stages: [
      {
        kind: 'stage',
        runAttempt: 1,
        sourceSha: SOURCE_SHA,
        stage: { stageId: STAGE_ID_1, name: 'vowen', version: '1.2.3' },
      },
    ],
  })

  // Multi layout with cycle
  const cycleDir = makeTempDir(t)
  writeJson(path.join(cycleDir, 'package.json'), {
    name: 'root',
    private: true,
  })
  writeFileSync(
    path.join(cycleDir, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
    'utf8',
  )
  writeJson(path.join(cycleDir, '.vowen/npm-workspace.json'), {
    schemaVersion: 1,
    mainPackage: '@org/a',
  })
  writeJson(path.join(cycleDir, 'packages/a/package.json'), {
    name: '@org/a',
    version: '1.2.3',
    dependencies: { '@org/b': '1.2.3' },
  })
  writeJson(path.join(cycleDir, 'packages/b/package.json'), {
    name: '@org/b',
    version: '1.2.3',
    dependencies: { '@org/a': '1.2.3' },
  })

  await assert.rejects(
    () =>
      readPublishStagesEvidence(
        {
          cwd: cycleDir,
          repository: REPO,
          runId: RUN_ID,
          packageName: '@org/a',
        },
        makeJournal({ packageName: '@org/a' }),
        (async () => ({
          code: 0,
          stdout: makeRunPayload(),
          stderr: '',
        })) as typeof runCapture,
      ),
    /Workspace publish dependency cycle: @org\/a, @org\/b\./,
  )

  // Multi layout ordered: @org/a depends on @org/b, so @org/b comes first even if announced second
  const multiDir = makeTempDir(t)
  writeJson(path.join(multiDir, 'package.json'), {
    name: 'root',
    private: true,
  })
  writeFileSync(
    path.join(multiDir, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
    'utf8',
  )
  writeJson(path.join(multiDir, '.vowen/npm-workspace.json'), {
    schemaVersion: 1,
    mainPackage: '@org/a',
  })
  writeJson(path.join(multiDir, 'packages/a/package.json'), {
    name: '@org/a',
    version: '1.2.3',
    dependencies: { '@org/b': '1.2.3' },
  })
  writeJson(path.join(multiDir, 'packages/b/package.json'), {
    name: '@org/b',
    version: '1.2.3',
  })
  const multiConfig = {
    cwd: multiDir,
    repository: REPO,
    runId: RUN_ID,
    packageName: '@org/a',
  }

  // Duplicate announcement
  await assert.rejects(
    () =>
      readPublishStagesEvidence(
        multiConfig,
        makeJournal({ packageName: '@org/a' }),
        (async (_cmd, args) => {
          if (args[0] === 'api') {
            return { code: 0, stdout: makeRunPayload(), stderr: '' }
          }
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [
                `+ @org/a@1.2.3 (staged with id ${STAGE_ID_1})`,
                `+ @org/a@1.2.3 (staged with id ${STAGE_ID_2})`,
              ],
            }),
            stderr: '',
          }
        }) as typeof runCapture,
      ),
    /Publish workflow announced @org\/a more than once\./,
  )

  // Version mismatch against declared package
  await assert.rejects(
    () =>
      readPublishStagesEvidence(
        multiConfig,
        makeJournal({ packageName: '@org/a' }),
        (async (_cmd, args) => {
          if (args[0] === 'api') {
            return { code: 0, stdout: makeRunPayload(), stderr: '' }
          }
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [
                `+ @org/a@1.2.3 (staged with id ${STAGE_ID_1})`,
                `+ @org/b@9.9.9 (staged with id ${STAGE_ID_2})`,
              ],
            }),
            stderr: '',
          }
        }) as typeof runCapture,
      ),
    /Publish workflow staged @org\/a, @org\/b; wanted every declared package: @org\/a, @org\/b\./,
  )

  // Completed stage identity mismatch
  await assert.rejects(
    () =>
      readPublishStagesEvidence(
        multiConfig,
        makeJournal({
          packageName: '@org/a',
          completedStages: [
            {
              name: '@org/b',
              version: '1.2.3',
              stageId: STAGE_ID_1,
              stageSha1: SHA1_2,
              stageSha512: SHA512_2,
              sourceSha: SOURCE_SHA,
            },
          ],
        }),
        (async (_cmd, args) => {
          if (args[0] === 'api') {
            return { code: 0, stdout: makeRunPayload(), stderr: '' }
          }
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [
                `+ @org/a@1.2.3 (staged with id ${STAGE_ID_1})`,
                `+ @org/b@1.2.3 (staged with id ${STAGE_ID_2})`,
              ],
              sourceLines: [
                `[bump] committed ${SOURCE_SHA} via the release App.`,
              ],
            }),
            stderr: '',
          }
        }) as typeof runCapture,
      ),
    /Completed stage identity changed for @org\/b@1\.2\.3\./,
  )

  // Active stage mismatch with persisted journal
  await assert.rejects(
    () =>
      readPublishStagesEvidence(
        multiConfig,
        makeJournal({
          packageName: '@org/a',
          stageId: STAGE_ID_2,
          targetVersion: '1.2.3',
        }),
        (async (_cmd, args) => {
          if (args[0] === 'api') {
            return { code: 0, stdout: makeRunPayload(), stderr: '' }
          }
          return {
            code: 0,
            stdout: makeStageLogs({
              announcements: [
                `+ @org/a@1.2.3 (staged with id ${STAGE_ID_1})`,
                `+ @org/b@1.2.3 (staged with id ${STAGE_ID_2})`,
              ],
              sourceLines: [
                `[bump] committed ${SOURCE_SHA} via the release App.`,
              ],
            }),
            stderr: '',
          }
        }) as typeof runCapture,
      ),
    /Workflow stages differ from the persisted active stage\./,
  )

  // Multi layout success with matching completedStages and active journal stage
  const multiSuccess = await readPublishStagesEvidence(
    multiConfig,
    makeJournal({
      packageName: '@org/a',
      stageId: STAGE_ID_1,
      targetVersion: '1.2.3',
      sourceSha: SOURCE_SHA,
      completedStages: [
        {
          name: '@org/b',
          version: '1.2.3',
          stageId: STAGE_ID_2,
          stageSha1: SHA1_1,
          stageSha512: SHA512_1,
          sourceSha: SOURCE_SHA,
        },
      ],
    }),
    (async (_cmd, args) => {
      if (args[0] === 'api') {
        return { code: 0, stdout: makeRunPayload(), stderr: '' }
      }
      return {
        code: 0,
        stdout: makeStageLogs({
          announcements: [
            `+ @org/a@1.2.3 (staged with id ${STAGE_ID_1})`,
            `+ @org/b@1.2.3 (staged with id ${STAGE_ID_2})`,
          ],
          sourceLines: [`[bump] committed ${SOURCE_SHA} via the release App.`],
        }),
        stderr: '',
      }
    }) as typeof runCapture,
  )
  assert.equal(multiSuccess.kind, 'stages')
  assert.deepEqual(
    multiSuccess.stages.map(item => item.stage.name),
    ['@org/b', '@org/a'],
  )
})

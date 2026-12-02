import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { BrowseTask } from '../../../../../.vowen/scripts/browser/browse/task.mts'
import {
  withEnv,
  withEnvSync,
} from '../../../../../.vowen/scripts/env/rewire.mts'
import {
  DEVELOPER_ID_PROFILE_TYPE_LABEL,
  IDENTIFIERS_ADD_URL,
  IDENTIFIERS_LIST_URL,
  PROFILES_ADD_URL,
  PROFILES_LIST_URL,
  deleteDeveloperIdProfile,
  downloadDeveloperIdProfile,
  driveAppIdentifierRegistration,
  driveDeveloperIdProfileCreation,
  getIdentifiersAddUrl,
  getIdentifiersListUrl,
  getProfilesAddUrl,
  getProfilesListUrl,
  readAppIdentifierState,
  readAppIdentifierTeam,
  readProfileListState,
  saveDeveloperIdProfileDownload,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-client.mts'
import { PROFILE_INPUT_MAX_BYTES } from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-file.mts'

const TEAM_ID = 'TEAM123456'

interface RecordedTask {
  calls: Array<{ tool: string; args: Record<string, unknown> | undefined }>
  handoffs: Array<{ reason: string; timeoutMs: number | undefined }>
  navigations: string[]
  task: BrowseTask
}

function createFakeTask(options: {
  evalResults?: Array<Record<string, unknown>>
  handoffResult?: unknown
}): RecordedTask {
  const navigations: string[] = []
  const handoffs: Array<{ reason: string; timeoutMs: number | undefined }> = []
  const calls: Array<{
    tool: string
    args: Record<string, unknown> | undefined
  }> = []
  const evalQueue = [...(options.evalResults ?? [])]

  const task: BrowseTask = {
    tabId: 1,
    async call<T = unknown>(
      tool: BrowseTask['call'] extends (
        t: infer Tool,
        ...rest: never[]
      ) => Promise<unknown>
        ? Tool
        : never,
      args?: Record<string, unknown>,
    ): Promise<T> {
      calls.push({ tool, args })
      const next = evalQueue.shift() ?? { state: 'unreadable', teamId: '' }
      return next as T
    },
    async close(): Promise<void> {},
    async handoff(reason: string, timeoutMs?: number): Promise<unknown> {
      handoffs.push({ reason, timeoutMs })
      return options.handoffResult ?? { outcome: 'continued' }
    },
    async navigate(url: string): Promise<unknown> {
      navigations.push(url)
      return { url }
    },
  }

  return { calls, handoffs, navigations, task }
}

function writeValidProfile(
  dir: string,
  name = 'test.provisionprofile',
): string {
  const filePath = path.join(dir, name)
  writeFileSync(filePath, 'x'.repeat(64), { mode: 0o600 })
  return filePath
}

test('exports Apple Developer portal URL constants and builds team-scoped URLs', () => {
  assert.equal(
    IDENTIFIERS_LIST_URL,
    'https://developer.apple.com/account/resources/identifiers/list',
  )
  assert.equal(
    IDENTIFIERS_ADD_URL,
    'https://developer.apple.com/account/resources/identifiers/add/bundleId',
  )
  assert.equal(
    PROFILES_LIST_URL,
    'https://developer.apple.com/account/resources/profiles/list',
  )
  assert.equal(
    PROFILES_ADD_URL,
    'https://developer.apple.com/account/resources/profiles/add',
  )
  assert.equal(DEVELOPER_ID_PROFILE_TYPE_LABEL, 'Developer ID')

  withEnvSync({ APPLE_TEAM_ID: TEAM_ID }, () => {
    assert.equal(
      getIdentifiersListUrl(),
      `${IDENTIFIERS_LIST_URL}?teamId=${TEAM_ID}`,
    )
    assert.equal(
      getIdentifiersAddUrl(),
      `${IDENTIFIERS_ADD_URL}?teamId=${TEAM_ID}`,
    )
    assert.equal(getProfilesListUrl(), `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`)
    assert.equal(getProfilesAddUrl(), `${PROFILES_ADD_URL}?teamId=${TEAM_ID}`)
  })
})

test('readAppIdentifierState reads valid states and falls back to unreadable', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const valid = createFakeTask({
      evalResults: [{ state: 'ready', teamId: TEAM_ID }],
    })
    assert.equal(
      await readAppIdentifierState(valid.task, 'com.vowen.app'),
      'ready',
    )
    assert.deepEqual(valid.navigations, [
      `${IDENTIFIERS_LIST_URL}?teamId=${TEAM_ID}`,
    ])
    assert.equal(valid.calls[0]?.tool, 'eval')
    assert.deepEqual(valid.calls[0]?.args?.['arg'], {
      origin: 'https://developer.apple.com',
      pathname: '/account/resources/identifiers/list',
      heading: 'Identifiers',
      name: 'com.vowen.app',
      presentState: 'ready',
    })

    const unknown = createFakeTask({
      evalResults: [{ state: 'unexpected', teamId: TEAM_ID }],
    })
    assert.equal(
      await readAppIdentifierState(unknown.task, 'com.vowen.app'),
      'unreadable',
    )
  })
})

test('readProfileListState reads valid states and falls back to unreadable', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const present = createFakeTask({
      evalResults: [{ state: 'present', teamId: TEAM_ID }],
    })
    assert.equal(
      await readProfileListState(present.task, 'vowen Developer ID'),
      'present',
    )
    assert.deepEqual(present.navigations, [
      `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`,
    ])
    assert.deepEqual(present.calls[0]?.args?.['arg'], {
      origin: 'https://developer.apple.com',
      pathname: '/account/resources/profiles/list',
      heading: 'Profiles',
      name: 'vowen Developer ID',
      presentState: 'present',
    })

    const unknown = createFakeTask({
      evalResults: [{ state: null }],
    })
    assert.equal(
      await readProfileListState(unknown.task, 'vowen Developer ID'),
      'unreadable',
    )
  })
})

test('readAppIdentifierTeam returns normalized state and string teamId', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const valid = createFakeTask({
      evalResults: [{ state: 'absent', teamId: TEAM_ID }],
    })
    assert.deepEqual(await readAppIdentifierTeam(valid.task, 'com.vowen.app'), {
      state: 'absent',
      teamId: TEAM_ID,
    })

    const nonString = createFakeTask({
      evalResults: [{ state: 'signed-out', teamId: 12_345 }],
    })
    assert.deepEqual(
      await readAppIdentifierTeam(nonString.task, 'com.vowen.app'),
      {
        state: 'signed-out',
        teamId: '',
      },
    )
  })
})

test('driveAppIdentifierRegistration succeeds after handoff and exact team verification', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const recorded = createFakeTask({
      evalResults: [{ state: 'ready', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })

    await driveAppIdentifierRegistration(recorded.task, {
      bundleIdentifier: 'com.vowen.app',
      description: 'Vowen App',
    })

    assert.deepEqual(recorded.navigations, [
      `${IDENTIFIERS_ADD_URL}?teamId=${TEAM_ID}`,
      `${IDENTIFIERS_LIST_URL}?teamId=${TEAM_ID}`,
    ])
    assert.equal(recorded.handoffs.length, 1)
    assert.match(recorded.handoffs[0]!.reason, /com\.vowen\.app/u)
    assert.equal(recorded.handoffs[0]?.timeoutMs, 15 * 60_000)
  })
})

test('driveAppIdentifierRegistration throws when handoff is incomplete or reread fails', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const aborted = createFakeTask({
      handoffResult: { outcome: 'cancelled' },
    })
    await assert.rejects(
      () =>
        driveAppIdentifierRegistration(aborted.task, {
          bundleIdentifier: 'com.vowen.app',
          description: 'Vowen App',
        }),
      /Apple Developer portal handoff did not complete/u,
    )

    const mismatch = createFakeTask({
      evalResults: [{ state: 'ready', teamId: 'OTHERTEAM1' }],
      handoffResult: { outcome: 'continued' },
    })
    await assert.rejects(
      () =>
        driveAppIdentifierRegistration(mismatch.task, {
          bundleIdentifier: 'com.vowen.app',
          description: 'Vowen App',
        }),
      /App ID registration failed/u,
    )
  })
})

test('saveDeveloperIdProfileDownload rejects invalid metadata and unsafe files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-dl-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const outputPath = path.join(dir, 'out', 'saved.provisionprofile')

  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 10, downloadPath: path.join(dir, 'small.provisionprofile') },
        outputPath,
      ),
    /Apple profile download returned invalid metadata/u,
  )

  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        {
          bytes: PROFILE_INPUT_MAX_BYTES + 1,
          downloadPath: path.join(dir, 'big.provisionprofile'),
        },
        outputPath,
      ),
    /Apple profile download returned invalid metadata/u,
  )

  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 64, downloadPath: 'relative/path.provisionprofile' },
        outputPath,
      ),
    /Apple profile download returned invalid metadata/u,
  )

  const subDir = path.join(dir, 'folder.provisionprofile')
  mkdirSync(subDir)
  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 64, downloadPath: subDir },
        outputPath,
      ),
    /Apple profile download refused/u,
  )

  const validSource = writeValidProfile(dir, 'source.provisionprofile')
  const symlinkSource = path.join(dir, 'link.provisionprofile')
  symlinkSync(validSource, symlinkSource)
  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 64, downloadPath: symlinkSource },
        outputPath,
      ),
    /Apple profile download refused/u,
  )

  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 128, downloadPath: validSource },
        outputPath,
      ),
    /Apple profile download refused/u,
  )

  const wrongExt = writeValidProfile(dir, 'wrong.mobileprovision')
  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 64, downloadPath: wrongExt },
        outputPath,
      ),
    /Apple profile download refused/u,
  )

  const writableSource = writeValidProfile(dir, 'writable.provisionprofile')
  chmodSync(writableSource, 0o666)
  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 64, downloadPath: writableSource },
        outputPath,
      ),
    /Apple profile download refused/u,
  )

  const wrongUidSource = writeValidProfile(dir, 'uid.provisionprofile')
  t.mock.method(process, 'getuid', () => 999_999)
  await assert.rejects(
    () =>
      saveDeveloperIdProfileDownload(
        { bytes: 64, downloadPath: wrongUidSource },
        outputPath,
      ),
    /Apple profile download refused/u,
  )
})

test('saveDeveloperIdProfileDownload copies, locks down permissions, and removes distinct source', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-save-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const source = writeValidProfile(dir, 'download.provisionprofile')
  chmodSync(source, 0o644)
  const destination = path.join(dir, 'nested', 'final.provisionprofile')

  const saved = await saveDeveloperIdProfileDownload(
    { bytes: 64, downloadPath: source },
    destination,
  )
  assert.equal(saved, path.resolve(destination))
  assert.equal(existsSync(source), false)
  assert.equal(readFileSync(saved, 'utf8'), 'x'.repeat(64))
  assert.equal(statSync(saved).mode & 0o777, 0o600)

  const inPlace = await saveDeveloperIdProfileDownload(
    { bytes: 64, downloadPath: saved },
    saved,
  )
  assert.equal(inPlace, saved)
  assert.equal(existsSync(saved), true)
})

test('driveDeveloperIdProfileCreation validates portal reread and local file', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-create-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const downloadPath = writeValidProfile(dir, 'created.provisionprofile')
    chmodSync(downloadPath, 0o644)

    const recorded = createFakeTask({
      evalResults: [{ state: 'present', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })

    const saved = await driveDeveloperIdProfileCreation(recorded.task, {
      bundleIdentifier: 'com.vowen.app',
      certificateLabel: 'Developer ID Application: Vowen Inc.',
      downloadPath,
      profileName: 'vowen-app Developer ID',
    })
    assert.equal(saved, path.resolve(downloadPath))
    assert.equal(statSync(saved).mode & 0o777, 0o600)
    assert.deepEqual(recorded.navigations, [
      `${PROFILES_ADD_URL}?teamId=${TEAM_ID}`,
      `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`,
    ])

    const failedReread = createFakeTask({
      evalResults: [{ state: 'absent', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })
    await assert.rejects(
      () =>
        driveDeveloperIdProfileCreation(failedReread.task, {
          bundleIdentifier: 'com.vowen.app',
          certificateLabel: 'Developer ID Application: Vowen Inc.',
          downloadPath,
          profileName: 'vowen-app Developer ID',
        }),
      /Profile creation failed/u,
    )

    const tinyPath = path.join(dir, 'tiny.provisionprofile')
    writeFileSync(tinyPath, 'short')
    const invalidFileTask = createFakeTask({
      evalResults: [{ state: 'present', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })
    await assert.rejects(
      () =>
        driveDeveloperIdProfileCreation(invalidFileTask.task, {
          bundleIdentifier: 'com.vowen.app',
          certificateLabel: 'Developer ID Application: Vowen Inc.',
          downloadPath: tinyPath,
          profileName: 'vowen-app Developer ID',
        }),
      /Apple profile file is unsafe or invalid/u,
    )
  })
})

test('downloadDeveloperIdProfile validates portal reread and local file', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-get-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const downloadPath = writeValidProfile(dir, 'existing.provisionprofile')
    const recorded = createFakeTask({
      evalResults: [{ state: 'present', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })

    const saved = await downloadDeveloperIdProfile(recorded.task, {
      downloadPath,
      profileName: 'vowen-app Developer ID',
    })
    assert.equal(saved, path.resolve(downloadPath))
    assert.deepEqual(recorded.navigations, [
      `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`,
      `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`,
    ])

    const failedReread = createFakeTask({
      evalResults: [{ state: 'ambiguous', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })
    await assert.rejects(
      () =>
        downloadDeveloperIdProfile(failedReread.task, {
          downloadPath,
          profileName: 'vowen-app Developer ID',
        }),
      /Profile download failed/u,
    )
  })
})

test('deleteDeveloperIdProfile verifies absence on configured team', async () => {
  await withEnv({ APPLE_TEAM_ID: TEAM_ID }, async () => {
    const ok = createFakeTask({
      evalResults: [{ state: 'absent', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })
    await deleteDeveloperIdProfile(ok.task, 'vowen-app Developer ID')
    assert.deepEqual(ok.navigations, [
      `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`,
      `${PROFILES_LIST_URL}?teamId=${TEAM_ID}`,
    ])

    const stillPresent = createFakeTask({
      evalResults: [{ state: 'present', teamId: TEAM_ID }],
      handoffResult: { outcome: 'continued' },
    })
    await assert.rejects(
      () =>
        deleteDeveloperIdProfile(stillPresent.task, 'vowen-app Developer ID'),
      /Profile deletion failed/u,
    )
  })
})

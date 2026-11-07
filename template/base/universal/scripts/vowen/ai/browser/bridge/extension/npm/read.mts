import type { BrowserBridgeInput, BrowserBridgeSession } from '../types.mts'
import { extensionChrome } from '../chrome.mts'

import { ownedTab, saveSessions } from '../state.mts'
import { npmIdentityMatches, readNpmIdentity } from './identity.mts'
import { fetchNpmContextPage } from './context/transport.mts'
import { inventoryOwnValue } from '../../../../../registry/npm/account/inventory/redaction.mts'

const stagedArtifactUrls = new Map<string, string>()

export async function npmStagedRead(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const identity = await readNpmIdentity(extensionChrome, session.tabId)
  if (!identity || identity.document.windowId !== session.windowId) {
    return { __proto__: null, state: 'auth' }
  }
  const { 0: observation } = await extensionChrome.scripting.executeScript({
    args: [
      `/settings/${encodeURIComponent(identity.principal)}/staged-packages`,
    ],
    target: {
      tabId: session.tabId,
      documentIds: [identity.document.documentId],
    },
    world: 'ISOLATED',
    func: fetchNpmContextPage,
  })
  if (observation?.documentId !== identity.document.documentId) {
    return { __proto__: null, state: 'error' }
  }
  await ownedTab(session)
  const finalIdentity = await readNpmIdentity(extensionChrome, session.tabId, {
    expectedDocumentId: identity.document.documentId,
  })
  if (!npmIdentityMatches(identity, finalIdentity)) {
    return { __proto__: null, state: 'auth' }
  }
  if (observation.result?.state !== 'ok') {
    return { __proto__: null, state: observation.result?.state ?? 'error' }
  }
  const result = stagedReadResult(
    observation.result.context,
    input.packageFilter,
    identity.principal,
  )
  if (result.state !== 'ok') {
    return result
  }
  const tarballs = []
  for (const raw of result.tarballs) {
    let artifactRef
    if (typeof raw.tarballUrl === 'string' && raw.tarballUrl) {
      const url = new URL(raw.tarballUrl, 'https://www.npmjs.com')
      if (url.origin === 'https://www.npmjs.com') {
        artifactRef = crypto.randomUUID()
        stagedArtifactUrls.set(artifactRef, url.href)
        url.search = ''
        url.hash = ''
        session.artifacts[artifactRef] = url.href
      }
    }
    const { tarballUrl, ...metadata } = raw
    tarballs.push({ ...metadata, artifactRef })
  }
  await saveSessions()
  return {
    __proto__: null,
    scope: result.scope,
    state: 'ok',
    tarballs,
    total: result.total,
  }
}

function stagedReadResult(
  context: unknown,
  packageFilter: string,
  account: string,
) {
  const stagedVersions = inventoryOwnValue(context, 'stagedVersions') as
    | { objects?: unknown | undefined; total?: unknown | undefined }
    | undefined
  if (!Array.isArray(stagedVersions?.objects)) {
    return { __proto__: null, state: 'error' as const }
  }
  const objects = stagedVersions.objects as Array<{
    created?: string | undefined
    createdAt?: string | undefined
    dateStaged?: string | undefined
    id?: string | undefined
    name?: string | undefined
    packageName?: string | undefined
    shasum?: string | undefined
    stagedBy?: { tarballUrl?: string | undefined } | undefined
    stageId?: string | undefined
    tag?: string | undefined
    tarball?: string | undefined
    tarballUrl?: string | undefined
    version?: string | undefined
  }>
  const filter = String(packageFilter || '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase()
  const tarballs = objects
    .map(raw => {
      const stagedBy =
        raw.stagedBy && typeof raw.stagedBy === 'object' ? raw.stagedBy : {}
      return {
        __proto__: null,
        createdAt: raw.dateStaged || raw.createdAt || raw.created,
        id: raw.stageId || raw.id || '',
        packageName: raw.packageName || raw.name || '',
        shasum: raw.shasum,
        tag: raw.tag,
        tarballUrl: stagedBy.tarballUrl || raw.tarballUrl || raw.tarball || '',
        version: raw.version || '',
      }
    })
    .filter(
      tarball =>
        !filter ||
        String(tarball.packageName)
          .replace(/^@/, '')
          .toLowerCase()
          .includes(filter),
    )
  return {
    __proto__: null,
    scope: account,
    state: 'ok' as const,
    tarballs,
    total:
      typeof stagedVersions?.total === 'number'
        ? stagedVersions.total
        : undefined,
  }
}

export async function npmStagedDownload(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const url =
    stagedArtifactUrls.get(input.artifactRef) ??
    session.artifacts?.[input.artifactRef]
  if (typeof url !== 'string') {
    return { __proto__: null, state: 'artifact-missing' }
  }
  const downloadId = await extensionChrome.downloads.download({
    conflictAction: 'uniquify',
    saveAs: false,
    url,
  })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const { 0: item } = await extensionChrome.downloads.search({
      id: downloadId,
    })
    if (item?.state === 'interrupted') {
      delete session.artifacts[input.artifactRef]
      stagedArtifactUrls.delete(input.artifactRef)
      await saveSessions()
      return { __proto__: null, state: 'interrupted' }
    }
    if (item?.state === 'complete') {
      delete session.artifacts[input.artifactRef]
      stagedArtifactUrls.delete(input.artifactRef)
      await saveSessions()
      return {
        __proto__: null,
        bytes: item.fileSize,
        filename: item.filename,
        state: 'complete',
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return { __proto__: null, state: 'timed-out' }
}
export async function npmVersionsRead(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [input.packageName],
    target: { tabId: session.tabId },
    func: async packageName => {
      const url = `/package/${encodeURI(packageName)}?activeTab=versions`
      const read = async (accept: string) => {
        // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- signed-in page request must use browser cookies
        const fetched = await fetch(url, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: {
            Accept: accept,
            'x-spiferack': accept === 'application/json' ? '1' : '0',
          },
        })
        return {
          __proto__: null,
          body: await fetched.text(),
          status: fetched.status,
        }
      }
      const classify = (bodies: Array<{ body: string; status: number }>) => {
        if (
          bodies.some(entry =>
            /verify you are human|just a moment|cloudflare/i.test(entry.body),
          )
        ) {
          return 'challenge'
        }
        if (
          bodies.some(entry => entry.status === 401 || entry.status === 403)
        ) {
          return 'auth'
        }
        return bodies.some(entry => entry.status < 200 || entry.status >= 400)
          ? 'error'
          : 'ok'
      }
      const payloadRowsFrom = (body: string) => {
        interface RawVersion {
          stageId?: string | undefined
          status?: string | undefined
          version?: string | undefined
          versionStatus?: string | undefined
        }
        interface VersionPayload {
          'dist-tags'?: { staged?: string | undefined } | undefined
          packument?:
            | {
                distTags?: { staged?: string | undefined } | undefined
                versions?:
                  | RawVersion[]
                  | { [version: string]: RawVersion }
                  | undefined
              }
            | undefined
          versions?:
            | RawVersion[]
            | { [version: string]: RawVersion }
            | undefined
        }
        let payload: VersionPayload = {}
        try {
          const parsed = JSON.parse(body)
          payload = (parsed?.context || parsed || {}) as VersionPayload
        } catch {}
        const packument = payload.packument || {}
        const versionSource = payload.versions || packument.versions || []
        const sourceRows = Array.isArray(versionSource)
          ? versionSource
          : Object.entries(versionSource).map(([version, raw]) => ({
              __proto__: null,
              version,
              ...(typeof raw === 'object' && raw !== null ? raw : {}),
            }))
        const lifecycles = new Set([
          'blocked',
          'deleted',
          'published',
          'staged',
          'validating',
        ])
        const stagedTag =
          packument.distTags?.staged || payload['dist-tags']?.staged
        return sourceRows.flatMap((raw: RawVersion) => {
          if (typeof raw.version !== 'string' || !raw.version) {
            return []
          }
          const statusText =
            typeof raw.status === 'string'
              ? raw.status
              : typeof raw.versionStatus === 'string'
                ? raw.versionStatus
                : undefined
          const token = statusText?.toLowerCase().replace(/[^a-z]/g, '')
          const status =
            token && lifecycles.has(token)
              ? token
              : raw.version === stagedTag
                ? 'staged'
                : undefined
          return [
            {
              __proto__: null,
              source: 'payload',
              ...(typeof raw.stageId === 'string'
                ? { stageId: raw.stageId }
                : {}),
              ...(status ? { status } : {}),
              ...(statusText ? { statusText } : {}),
              version: raw.version,
            },
          ]
        })
      }
      const markupRowsFrom = (body: string) => {
        const rows = []
        const seen = new Set()
        // npm identifies held versions with filterPackage/filterVersion links in either query order.
        const patterns = [
          /staged-packages\?filterPackage=[^"'&\s]+(?:&|&amp;)filterVersion=([^"'&\s]+)/gi,
          /staged-packages\?filterVersion=([^"'&\s]+)(?:&|&amp;)filterPackage=/gi,
        ]
        for (let i = 0, { length } = patterns; i < length; i += 1) {
          const pattern = patterns[i]!
          let match = pattern.exec(body)
          while (match) {
            let version = match[1]!
            try {
              version = decodeURIComponent(version)
            } catch {}
            if (version && !seen.has(version)) {
              seen.add(version)
              rows.push({
                __proto__: null,
                source: 'markup',
                status: 'staged',
                version,
              })
            }
            match = pattern.exec(body)
          }
        }
        return rows
      }
      const payloadResponse = await read('application/json')
      const htmlResponse = await read('text/html')
      const bodies = [payloadResponse, htmlResponse]
      const state = classify(bodies)
      if (state !== 'ok') {
        return { __proto__: null, state }
      }
      const payloadRows = payloadRowsFrom(payloadResponse.body)
      const markupRows = markupRowsFrom(htmlResponse.body)
      const byVersion = new Map(payloadRows.map(row => [row.version, row]))
      for (let i = 0, { length } = markupRows; i < length; i += 1) {
        const row = markupRows[i]!
        byVersion.set(row.version, row)
      }
      return {
        __proto__: null,
        markupRowCount: markupRows.length,
        payloadRowCount: payloadRows.length,
        rows: [...byVersion.values()],
        stagedCopyPresent:
          /maintainer approval is required|review it in staged packages/i.test(
            htmlResponse.body,
          ),
        state: 'ok',
      }
    },
  })
  return result || { __proto__: null, state: 'error' }
}
export async function npmOrgInvite(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await ownedTab(session)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [input.org, input.entity, input.team],
    target: { tabId: session.tabId },
    func: async (org, entity, team) => {
      const contextUrl = `/settings/${encodeURIComponent(org)}/invite`
      const read = async () => {
        // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- signed-in page request must use browser cookies
        const fetched = await fetch(contextUrl, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'application/json', 'x-spiferack': '1' },
        })
        const body = await fetched.text()
        if (/verify you are human|just a moment|cloudflare/i.test(body)) {
          return { __proto__: null, state: 'challenge' }
        }
        if (!fetched.ok) {
          return {
            __proto__: null,
            state:
              fetched.status === 401 || fetched.status === 403
                ? 'auth'
                : 'error',
          }
        }
        let parsed
        try {
          parsed = JSON.parse(body)
        } catch {
          return { __proto__: null, state: 'error' }
        }
        const context = parsed?.context || {}
        const objects = Array.isArray(context.list?.objects)
          ? context.list.objects
          : []
        const invitations = Array.isArray(context.pendingInvitations)
          ? context.pendingInvitations
          : Array.isArray(context.invitations)
            ? context.invitations
            : []
        return {
          __proto__: null,
          members: objects.flatMap(
            (item: { user?: { name?: string | undefined } | undefined }) =>
              typeof item.user?.name === 'string' ? [item.user.name] : [],
          ),
          pending: invitations.flatMap((item: { name?: string | undefined }) =>
            typeof item.name === 'string' ? [item.name] : [],
          ),
          state: 'ok',
        }
      }
      const before = await read()
      if (before.state !== 'ok') {
        return { __proto__: null, state: before.state }
      }
      if (before.members.includes(entity)) {
        return { __proto__: null, outcome: 'already-member', state: 'ok' }
      }
      if (before.pending.includes(entity)) {
        return { __proto__: null, outcome: 'already-invited', state: 'ok' }
      }
      const form = document.querySelector<HTMLFormElement>(
        'form[action*="/invite"]',
      )
      if (!form) {
        return { __proto__: null, state: 'form-missing' }
      }
      const formData = new FormData(form)
      formData.set('entity', entity)
      formData.set('team', team)
      formData.set('role', 'developer')
      // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- signed-in page mutation must use browser cookies
      const posted = await fetch(form.action, {
        body: formData,
        credentials: 'same-origin',
        method: form.method || 'POST',
      })
      const after = await read()
      if (after.state !== 'ok') {
        return { __proto__: null, state: 'verification-failed' }
      }
      if (after.pending.includes(entity)) {
        return { __proto__: null, outcome: 'invited', state: 'ok' }
      }
      if (after.members.includes(entity)) {
        return { __proto__: null, outcome: 'already-member', state: 'ok' }
      }
      return {
        __proto__: null,
        postStatus: posted.status,
        state: 'verification-failed',
      }
    },
  })
  return result || { __proto__: null, state: 'error' }
}

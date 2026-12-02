import crypto from 'node:crypto'

import { resolveGitHubToken } from '../../github/token.mts'
import { parseRemoteCiGitHubPushUrl } from '../../ci/gates/remote-target.mts'
import { probeMembership } from '../../member/vowen-membership.mts'
import type { ReservationAttestation } from './attestation.mts'
import { isReservationSha, reservationRecord } from './attestation.mts'
import {
  readReservationTree,
  rejectReservationEvidence,
  verifyReservationCommit,
  verifyReservationManifests,
  verifyReservationTrees,
} from './provenance.mts'
import type { ReservationRequest, ReservationResult } from './provenance.mts'

import {
  inspectReservationArchive,
  RESERVATION_ASSET_MAX_BYTES,
  RESERVATION_METADATA_MAX_BYTES,
} from './archive.mts'

export interface ReservationReadIo {
  readJson: (endpoint: string) => Promise<unknown>
  readAsset: (url: string) => Promise<Uint8Array>
}

async function readBoundedResponse(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (!reader) {
    return new Uint8Array()
  }
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const result = await reader.read()
    if (result.done) {
      break
    }
    length += result.value.length
    if (length > maxBytes) {
      await reader.cancel()
      throw new Error('GitHub response exceeded the size limit.')
    }
    chunks.push(result.value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

async function readReservationBlob(
  io: ReservationReadIo,
  prefix: string,
  sha: string,
): Promise<Buffer> {
  const value = reservationRecord(
    await io.readJson(prefix + '/git/blobs/' + sha),
  )
  const content = value['content']
  const size = value['size']
  if (
    value['sha'] !== sha ||
    value['encoding'] !== 'base64' ||
    typeof content !== 'string' ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > RESERVATION_METADATA_MAX_BYTES
  ) {
    rejectReservationEvidence('an unavailable or oversized metadata blob')
  }
  const bytes = Buffer.from(content, 'base64')
  if (
    bytes.length !== size ||
    content.replace(/\n/gu, '') !== bytes.toString('base64') ||
    crypto
      .createHash('sha1')
      .update('blob ' + size + '\0')
      .update(bytes)
      .digest('hex') !== sha
  ) {
    rejectReservationEvidence('a metadata blob with the wrong object identity')
  }
  return bytes
}

interface ReservationReadContext {
  repository: string
  request: ReservationRequest
  io: ReservationReadIo
  prefix: string
  evidence: ReservationAttestation
  publishedTarball?: Uint8Array | undefined
}

function verifyReservationRequest(
  request: ReservationRequest,
  repository: string,
): ReservationAttestation {
  const evidence = request.source.reservation
  if (
    !evidence ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository) ||
    evidence.repository !== repository ||
    request.source.gitCommit !== evidence.gitCommit ||
    request.source.uri !==
      'git+https://github.com/' + repository + '@' + evidence.ref ||
    evidence.subject !==
      'pkg:npm/' + request.name.replace(/^@/u, '%40') + '@' + request.version ||
    !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/u.test(request.name) ||
    !/^\d+\.\d+\.\d+$/u.test(request.version) ||
    request.tag.tag !== 'v' + request.version ||
    !isReservationSha(request.tag.commit)
  ) {
    rejectReservationEvidence('missing or mismatched attestation identity')
  }
  return evidence
}

async function readReservationSource(
  context: ReservationReadContext,
): Promise<Buffer> {
  const { repository, request, io, prefix, evidence } = context
  const repo = reservationRecord(await io.readJson(prefix))
  if (
    repo['full_name'] !== repository ||
    typeof repo['default_branch'] !== 'string' ||
    evidence.ref !== 'refs/heads/' + repo['default_branch']
  ) {
    rejectReservationEvidence('an unexpected workflow default branch')
  }
  const child = await io.readJson(prefix + '/commits/' + request.tag.commit)
  const childTreeSha = verifyReservationCommit(
    child,
    evidence.gitCommit,
    request.tag.commit,
  )
  const parent = reservationRecord(
    await io.readJson(prefix + '/git/commits/' + evidence.gitCommit),
  )
  const parentTreeSha = reservationRecord(parent['tree'])['sha']
  if (
    parent['sha'] !== evidence.gitCommit ||
    !isReservationSha(parentTreeSha)
  ) {
    rejectReservationEvidence('an unmatched attested parent')
  }
  const treeCache = new Map<string, unknown>()
  for (const sha of new Set([childTreeSha, parentTreeSha])) {
    treeCache.set(sha, await io.readJson(prefix + '/git/trees/' + sha))
  }
  const parentTree = readReservationTree(
    treeCache.get(parentTreeSha),
    parentTreeSha,
  )
  const childTree = readReservationTree(
    treeCache.get(childTreeSha),
    childTreeSha,
  )
  verifyReservationTrees(parentTree, childTree)
  const parentManifest = await readReservationBlob(
    io,
    prefix,
    parentTree.get('package.json')!.sha,
  )
  const childManifest = await readReservationBlob(
    io,
    prefix,
    childTree.get('package.json')!.sha,
  )
  const changelog = await readReservationBlob(
    io,
    prefix,
    childTree.get('CHANGELOG.md')!.sha,
  )
  const decoder = new TextDecoder('utf-8', { fatal: true })
  verifyReservationManifests(
    decoder.decode(parentManifest),
    decoder.decode(childManifest),
    request.name,
    request.version,
  )
  const heading =
    '## [' +
    request.version +
    '](https://github.com/' +
    repository +
    '/releases/tag/' +
    request.tag.tag +
    ') - '
  if (
    !decoder
      .decode(changelog)
      .split(/\r?\n/u)
      .some(line => line.startsWith(heading))
  ) {
    rejectReservationEvidence('a missing canonical release heading')
  }
  return changelog
}

async function readReservationReleaseAssets(
  context: ReservationReadContext,
): Promise<unknown[]> {
  const { repository, request, io, prefix } = context
  const release = reservationRecord(
    await io.readJson(prefix + '/releases/tags/' + request.tag.tag),
  )
  const releaseId = release['id']
  const assets = release['assets']
  if (
    release['immutable'] !== true ||
    release['draft'] !== false ||
    release['tag_name'] !== request.tag.tag ||
    release['html_url'] !==
      'https://github.com/' + repository + '/releases/tag/' + request.tag.tag ||
    typeof releaseId !== 'number' ||
    !Number.isSafeInteger(releaseId) ||
    releaseId <= 0 ||
    release['url'] !==
      'https://api.github.com/' + prefix + '/releases/' + releaseId ||
    !Array.isArray(assets) ||
    assets.length >= 100
  ) {
    rejectReservationEvidence('a mutable, foreign, or incomplete release')
  }
  return assets
}

async function readReservationAsset(
  context: ReservationReadContext,
): Promise<Uint8Array> {
  if (context.publishedTarball) {
    return verifyPublishedTarball(context.publishedTarball, context.evidence)
  }
  const { repository, request, io, evidence } = context
  const assets = await readReservationReleaseAssets(context)
  const assetName =
    request.name.replace(/^@/u, '').replace('/', '-') +
    '-' +
    request.version +
    '.tgz'
  const matching = assets
    .map(reservationRecord)
    .filter(asset => asset['name'] === assetName)
  const asset = matching[0]
  const assetUrl =
    'https://github.com/' +
    repository +
    '/releases/download/' +
    request.tag.tag +
    '/' +
    assetName
  if (
    matching.length !== 1 ||
    asset?.['state'] !== 'uploaded' ||
    asset['browser_download_url'] !== assetUrl ||
    typeof asset['size'] !== 'number' ||
    !Number.isSafeInteger(asset['size']) ||
    asset['size'] <= 0 ||
    asset['size'] > RESERVATION_ASSET_MAX_BYTES
  ) {
    rejectReservationEvidence('missing or ambiguous canonical release bytes')
  }
  const bytes = await io.readAsset(assetUrl)
  if (
    bytes.length !== asset['size'] ||
    bytes.length > RESERVATION_ASSET_MAX_BYTES ||
    crypto.createHash('sha512').update(bytes).digest('hex') !== evidence.sha512
  ) {
    rejectReservationEvidence(
      'an artifact digest unequal to the attested subject',
    )
  }
  return bytes
}

function verifyPublishedTarball(
  bytes: Uint8Array,
  evidence: ReservationAttestation,
): Uint8Array {
  if (
    bytes.length === 0 ||
    bytes.length > RESERVATION_ASSET_MAX_BYTES ||
    crypto.createHash('sha512').update(bytes).digest('hex') !== evidence.sha512
  ) {
    rejectReservationEvidence(
      'a published artifact digest unequal to the attested subject',
    )
  }
  return bytes
}

async function verifyReservationTag(
  context: ReservationReadContext,
): Promise<void> {
  const { request, io, prefix } = context
  const tag = reservationRecord(
    await io.readJson(prefix + '/git/ref/tags/' + request.tag.tag),
  )
  let target = reservationRecord(tag['object'])
  for (let depth = 0; target['type'] === 'tag' && depth < 5; depth += 1) {
    if (!isReservationSha(target['sha'])) {
      rejectReservationEvidence('an invalid annotated tag object')
    }
    const annotated = reservationRecord(
      await io.readJson(prefix + '/git/tags/' + target['sha']),
    )
    if (annotated['sha'] !== target['sha']) {
      rejectReservationEvidence('an unmatched annotated tag object')
    }
    target = reservationRecord(annotated['object'])
  }
  if (
    tag['ref'] !== 'refs/tags/' + request.tag.tag ||
    target['type'] !== 'commit' ||
    target['sha'] !== request.tag.commit
  ) {
    rejectReservationEvidence('a release tag that changed during verification')
  }
}

export async function verifyReservationProvenance(config: {
  repository: string
  request: ReservationRequest
  io: ReservationReadIo
  publishedTarball?: Uint8Array | undefined
}): Promise<ReservationResult> {
  const { repository, request } = config
  try {
    const evidence = verifyReservationRequest(request, repository)
    const context = { ...config, prefix: 'repos/' + repository, evidence }
    const changelog = await readReservationSource(context)
    const bytes = await readReservationAsset(context)
    inspectReservationArchive(bytes, request, changelog)
    await verifyReservationTag(context)
    return {
      kind: 'verified',
      evidence: {
        attestedCommit: evidence.gitCommit,
        releaseCommit: request.tag.commit,
        assetSha512: evidence.sha512,
        invocation: evidence.invocation,
        tag: request.tag.tag,
      },
    }
  } catch {
    return {
      kind: 'rejected',
      detail:
        'reservation source equivalence could not be verified from complete immutable evidence',
    }
  }
}

export async function readReservationProvenance(
  repo: string,
  request: ReservationRequest,
  options?: { readonly publishedTarball?: Uint8Array | undefined } | undefined,
): Promise<ReservationResult> {
  const config = { __proto__: null, ...options }
  const origin = probeMembership(repo).originUrl
  const repository = origin ? parseRemoteCiGitHubPushUrl(origin) : undefined
  if (!repository) {
    return {
      kind: 'rejected',
      detail: 'the audit repository could not be identified',
    }
  }
  const token = await resolveGitHubToken()
  return await verifyReservationProvenance({
    repository,
    request,
    publishedTarball: config.publishedTarball,
    io: {
      readJson: async endpoint => {
        const response = await fetch('https://api.github.com/' + endpoint, {
          headers: {
            accept: 'application/vnd.github+json',
            ...(token ? { authorization: 'Bearer ' + token } : {}),
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        if (!response.ok || response.redirected) {
          throw new Error(`GitHub API returned HTTP ${response.status}.`)
        }
        const bytes = await readBoundedResponse(response, 4 * 1024 * 1024)
        return JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        )
      },
      readAsset: async url => {
        const response = await fetch(url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(15_000),
        })
        if (!response.ok) {
          throw new Error(`GitHub asset returned HTTP ${response.status}.`)
        }
        return await readBoundedResponse(response, RESERVATION_ASSET_MAX_BYTES)
      },
    },
  })
}

import path from 'node:path'

import { gitOut } from '../_shared/git/branch.mts'
import { commandsFor } from '../_shared/shell/command.mts'

const REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u

interface LeasePush {
  readonly branch: string
  readonly expected: string
  readonly remote: string
  readonly source: string
}

function isObjectId(value: string): boolean {
  return /^[a-f0-9]+$/iu.test(value) && [40, 64].includes(value.length)
}

function branchName(ref: string): string | undefined {
  if (ref.startsWith('refs/heads/')) {
    return ref.slice('refs/heads/'.length) || undefined
  }
  return ref.startsWith('refs/') || ref.includes('*') ? undefined : ref
}

function parseLeasePush(args: readonly string[]): LeasePush | undefined {
  if (args[0] !== 'push' || args.length !== 4) {
    return undefined
  }
  const pushArgs = args.slice(1)
  const lease = pushArgs.find(arg => arg.startsWith('--force-with-lease='))
  if (
    !lease ||
    pushArgs.filter(arg => arg.startsWith('--force-with-lease=')).length !== 1
  ) {
    return undefined
  }
  const operands = pushArgs.filter(arg => arg !== lease)
  const { 0: remote, 1: refspec } = operands
  if (!remote || !REMOTE_RE.test(remote) || !refspec) {
    return undefined
  }
  const leaseValue = lease.slice('--force-with-lease='.length)
  const separator = leaseValue.lastIndexOf(':')
  if (separator < 1) {
    return undefined
  }
  const branch = branchName(leaseValue.slice(0, separator))
  const expected = leaseValue.slice(separator + 1)
  if (!branch || !isObjectId(expected)) {
    return undefined
  }
  const refParts = refspec.split(':')
  const { 0: source, 1: destinationRef } = refParts
  if (refParts.length !== 2 || !source || !destinationRef) {
    return undefined
  }
  if (branchName(destinationRef) !== branch) {
    return undefined
  }
  return { branch, expected, remote, source }
}

function snapshotHasLease(snapshot: string, lease: LeasePush): boolean {
  const { branch, expected, remote } = lease
  const remotePrefix = `refs/remotes/${remote}/`
  const refs = new Map<string, readonly string[]>()
  const lines = snapshot.split(/\r?\n/u)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const fields = line.split('\0')
    const ref = fields[0]
    if (ref) {
      refs.set(ref, fields)
    }
  }
  const local = refs.get(`refs/heads/${branch}`)
  const remoteHead = refs.get(`${remotePrefix}HEAD`)
  const tracking = refs.get(`${remotePrefix}${branch}`)
  const symbolicHead = remoteHead?.[4]
  const trackingSha = tracking?.[5]
  return Boolean(
    local?.[1] === '*' &&
    local[2] === remote &&
    local[3] === `refs/heads/${branch}` &&
    symbolicHead?.startsWith(remotePrefix) &&
    symbolicHead.slice(remotePrefix.length) !== branch &&
    trackingSha &&
    isObjectId(trackingSha) &&
    trackingSha.toLowerCase() === expected.toLowerCase(),
  )
}

function branchLeaseMatches(repoDir: string, lease: LeasePush): boolean {
  const { branch, source } = lease
  if (
    branch === 'main' ||
    branch === 'master' ||
    ![branch, `refs/heads/${branch}`, 'HEAD'].includes(source)
  ) {
    return false
  }
  const snapshot = gitOut(repoDir, [
    'for-each-ref',
    '--format=%(refname)%00%(HEAD)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(symref)%00%(objectname)',
  ])
  return snapshot ? snapshotHasLease(snapshot, lease) : false
}

function remoteUrlsMatch(repoDir: string, remote: string): boolean {
  const fetchUrl = gitOut(repoDir, ['remote', 'get-url', '--all', remote])
  const pushUrl = gitOut(repoDir, [
    'remote',
    'get-url',
    '--push',
    '--all',
    remote,
  ])
  return Boolean(
    fetchUrl &&
    pushUrl &&
    !fetchUrl.includes('\n') &&
    !pushUrl.includes('\n') &&
    fetchUrl === pushUrl,
  )
}

export function pinnedFeatureLeaseAllowed(
  command: string,
  cwd?: string | undefined,
): boolean {
  if (/[;&|<>()`$\n\r\\]/u.test(command) || !/^git\s/u.test(command.trim())) {
    return false
  }
  const parsed = commandsFor(command, 'git')
  if (parsed.length !== 1 || parsed[0]?.viaEval || parsed[0]?.viaVariable) {
    return false
  }
  if (!cwd || !path.isAbsolute(cwd)) {
    return false
  }
  const lease = parseLeasePush(parsed[0]!.args)
  return Boolean(
    lease &&
    branchLeaseMatches(cwd, lease) &&
    remoteUrlsMatch(cwd, lease.remote),
  )
}

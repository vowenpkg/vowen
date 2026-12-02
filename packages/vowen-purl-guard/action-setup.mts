import {
  access,
  appendFile,
  chmod,
  mkdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  PURL_GUARD_SHIM_COMMANDS,
  posixPurlGuardShimLines,
  purlGuardBinaryPath,
  windowsPurlGuardShimLines,
} from './shims.mts'

const GHCR_REPOSITORY = 'vowenpkg/vowen/purl-guard'
const MAX_BINARY_ARCHIVE_BYTES = 50_000_000
const MAX_EXPANDED_ARCHIVE_BYTES = 100_000_000

export function purlGuardPlatformKey(
  platform: NodeJS.Platform,
  architecture: string,
  glibc = true,
): string {
  const os =
    platform === 'darwin'
      ? 'darwin'
      : platform === 'win32'
        ? 'win32'
        : platform === 'linux'
          ? 'linux'
          : ''
  if (!os || !['arm64', 'x64'].includes(architecture))
    throw new Error(
      `Unsupported PURL Guard platform: ${platform}/${architecture}`,
    )
  return `${os}-${architecture === 'x64' ? 'x64' : 'arm64'}${os === 'linux' && !glibc ? '-musl' : ''}`
}

export async function registryFetch(
  url: string,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const accept =
    'application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json'
  let response = await fetchImpl(url, { headers: { accept } })
  if (response.status !== 401) return response
  const challenge = response.headers.get('www-authenticate') ?? ''
  if (!challenge.startsWith('Bearer '))
    throw new Error(
      'GHCR did not offer a bearer token for the PURL Guard binary.',
    )
  const parameters = Object.fromEntries(
    [...challenge.slice(7).matchAll(/([A-Za-z]+)="([^"]*)"/gu)].map(match => [
      match[1]!,
      match[2]!,
    ]),
  )
  if (!parameters['realm'] || !parameters['scope'])
    throw new Error('GHCR returned an invalid authentication challenge.')
  const tokenUrl = new URL(parameters['realm'])
  if (
    tokenUrl.origin !== 'https://ghcr.io' ||
    parameters['scope'] !== `repository:${GHCR_REPOSITORY}:pull`
  )
    throw new Error(
      'GHCR returned an unexpected authentication realm or scope.',
    )
  if (parameters['service'])
    tokenUrl.searchParams.set('service', parameters['service'])
  tokenUrl.searchParams.set('scope', parameters['scope'])
  const tokenResponse = await fetchImpl(tokenUrl)
  if (!tokenResponse.ok) {
    const visibilityHint =
      tokenResponse.status === 401
        ? ' Check that vowenpkg/vowen/purl-guard is publicly pullable.'
        : ''
    throw new Error(
      `GHCR token request failed with HTTP ${tokenResponse.status}.${visibilityHint}`,
    )
  }
  const tokenBody = (await tokenResponse.json()) as {
    token?: string
    access_token?: string
  }
  const token = tokenBody.token ?? tokenBody.access_token
  if (!token)
    throw new Error('GHCR token response did not include a pull token.')
  response = await fetchImpl(url, {
    headers: { accept, authorization: `Bearer ${token}` },
  })
  return response
}

export function extractProxyBinary(
  archive: Uint8Array,
  expectedName?: string,
): Uint8Array {
  const tar = gunzipSync(archive, {
    maxOutputLength: MAX_EXPANDED_ARCHIVE_BYTES,
  })
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/u, '')
    const size = Number.parseInt(
      header.subarray(124, 136).toString('ascii').replace(/\0.*$/u, '').trim(),
      8,
    )
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      offset + 512 + size > tar.length
    )
      throw new Error('PURL Guard GHCR archive has an invalid entry size.')
    if (
      name === (expectedName ?? 'vowen-purl-guard') ||
      (!expectedName && name === 'vowen-purl-guard.exe')
    )
      return tar.subarray(offset + 512, offset + 512 + size)
    offset += 512 + Math.ceil(size / 512) * 512
  }
  throw new Error('PURL Guard GHCR archive did not contain its executable.')
}

export async function installActionPurlGuardBinary(options: {
  readonly destination: string
  readonly platform?: NodeJS.Platform
  readonly architecture?: string
  readonly glibc?: boolean
  readonly fetch?: typeof fetch
}): Promise<string> {
  const platform = options.platform ?? process.platform
  const artifact = purlGuardPlatformKey(
    platform,
    options.architecture ?? process.arch,
    options.glibc ??
      Boolean(process.report?.getReport().header.glibcVersionRuntime),
  )
  const fetchImpl = options.fetch ?? globalThis.fetch
  const manifestUrl = `https://ghcr.io/v2/${GHCR_REPOSITORY}/manifests/latest-${artifact}`
  const manifestResponse = await registryFetch(manifestUrl, fetchImpl)
  if (!manifestResponse.ok)
    throw new Error(
      `GHCR PURL Guard manifest request failed with HTTP ${manifestResponse.status}.`,
    )
  const manifest = (await manifestResponse.json()) as {
    layers?: { digest?: string; mediaType?: string; size?: number }[]
    blobs?: { digest?: string; mediaType?: string; size?: number }[]
  }
  const layer = [...(manifest.layers ?? []), ...(manifest.blobs ?? [])].find(
    item =>
      item.mediaType === 'application/vnd.vowen.purl-guard.binary.v1+tar.gz' &&
      item.digest &&
      item.size !== undefined,
  )
  if (
    !layer?.digest ||
    layer.size === undefined ||
    layer.size > MAX_BINARY_ARCHIVE_BYTES
  )
    throw new Error('GHCR PURL Guard manifest has no supported binary layer.')
  const blobUrl = `https://ghcr.io/v2/${GHCR_REPOSITORY}/blobs/${layer.digest}`
  const blobResponse = await registryFetch(blobUrl, fetchImpl)
  if (!blobResponse.ok)
    throw new Error(
      `GHCR PURL Guard binary request failed with HTTP ${blobResponse.status}.`,
    )
  const blob = new Uint8Array(await blobResponse.arrayBuffer())
  if (
    blob.byteLength > MAX_BINARY_ARCHIVE_BYTES ||
    createHash('sha256').update(blob).digest('hex') !==
      layer.digest.replace(/^sha256:/u, '')
  )
    throw new Error('GHCR PURL Guard binary failed size or digest validation.')
  const binary = extractProxyBinary(
    blob,
    platform === 'win32' ? 'vowen-purl-guard.exe' : 'vowen-purl-guard',
  )
  if (binary.byteLength === 0)
    throw new Error('GHCR PURL Guard executable was empty.')
  await mkdir(path.dirname(options.destination), {
    recursive: true,
    mode: 0o700,
  })
  await writeFile(options.destination, binary, { mode: 0o700 })
  await chmod(options.destination, 0o700)
  return options.destination
}

export function actionShimDirectory(runnerTemp: string): string {
  return path.join(runnerTemp, 'vowen-purl-guard-bin')
}

export async function isExecutableFile(
  filename: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    const details = await stat(filename)
    if (!details.isFile()) return false
    if (platform === 'win32') return true
    await access(filename, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function resolveActionExecutable(options: {
  readonly command: string
  readonly pathValue: string
  readonly platform?: NodeJS.Platform
  readonly pathExt?: string
}): Promise<string> {
  const platform = options.platform ?? process.platform
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const delimiter = platform === 'win32' ? ';' : path.delimiter
  const directories = options.pathValue.split(delimiter).filter(Boolean)
  const extensions =
    platform === 'win32'
      ? [
          '',
          ...(options.pathExt ?? '.COM;.EXE;.BAT;.CMD')
            .split(';')
            .filter(Boolean),
        ]
      : ['']
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = pathApi.join(directory, options.command + extension)
      if (await isExecutableFile(candidate, platform)) return candidate
    }
  }
  return ''
}

export async function writeActionPurlGuardShims(options: {
  readonly binDir: string
  readonly pathValue: string
  readonly proxy: string
  readonly platform?: NodeJS.Platform
  readonly pathExt?: string
  readonly commands?: readonly string[]
}): Promise<readonly string[]> {
  const platform = options.platform ?? process.platform
  const windows = platform === 'win32'
  const commands = options.commands ?? PURL_GUARD_SHIM_COMMANDS
  await mkdir(options.binDir, { recursive: true, mode: 0o700 })
  const written: string[] = []
  for (const command of commands) {
    const real = await resolveActionExecutable({
      command,
      pathValue: options.pathValue,
      pathExt: options.pathExt,
      platform,
    })
    if (!real) continue
    const filename = path.join(
      options.binDir,
      windows ? `${command}.cmd` : command,
    )
    const lines = windows
      ? windowsPurlGuardShimLines(command, real, options.proxy)
      : posixPurlGuardShimLines(command, real, options.proxy)
    await writeFile(filename, `${lines.join(windows ? '\r\n' : '\n')}\n`, {
      mode: 0o700,
    })
    written.push(filename)
  }
  return written
}

export async function setupActionPurlGuard(
  options: {
    readonly runnerTemp?: string
    readonly githubPath?: string
    readonly githubEnv?: string
    readonly pathValue?: string
    readonly platform?: NodeJS.Platform
    readonly architecture?: string
    readonly glibc?: boolean
    readonly proxyBinary?: string
    readonly fetch?: typeof fetch
    readonly pathExt?: string
    readonly commands?: readonly string[]
  } = {},
): Promise<readonly string[]> {
  const runnerTemp =
    options.runnerTemp ?? process.env.RUNNER_TEMP ?? os.tmpdir()
  const githubPath = options.githubPath ?? process.env.GITHUB_PATH
  const githubEnv = options.githubEnv ?? process.env.GITHUB_ENV
  if (!githubPath)
    throw new Error('GITHUB_PATH is required to install package-manager shims.')
  if (!githubEnv)
    throw new Error(
      'GITHUB_ENV is required to expose the PURL Guard shim directory.',
    )
  const binDir = actionShimDirectory(runnerTemp)
  const windows = (options.platform ?? process.platform) === 'win32'
  const commands = options.commands ?? PURL_GUARD_SHIM_COMMANDS
  const installed = await Promise.all(
    commands.map(
      async command =>
        await resolveActionExecutable({
          command,
          pathValue: options.pathValue ?? process.env.PATH ?? '',
          pathExt: options.pathExt,
          platform: options.platform,
        }),
    ),
  )
  const availableCommands = commands.filter(
    (_command, index) => installed[index],
  )
  if (availableCommands.length === 0)
    throw new Error('No supported package manager was found on PATH.')
  const proxy =
    options.proxyBinary ??
    (await installActionPurlGuardBinary({
      destination: purlGuardBinaryPath(binDir, windows),
      platform: options.platform,
      architecture: options.architecture,
      glibc: options.glibc,
      fetch: options.fetch,
    }))
  const written = await writeActionPurlGuardShims({
    binDir,
    proxy,
    pathValue: options.pathValue ?? process.env.PATH ?? '',
    platform: options.platform,
    pathExt: options.pathExt,
    commands: availableCommands,
  })
  if (written.length === 0)
    throw new Error('No supported package manager was found on PATH.')
  await appendFile(githubPath, `${binDir}\n`)
  await appendFile(githubEnv, `VPG_SHIM_DIR=${binDir}\n`)
  return written
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await setupActionPurlGuard()
  } catch (error) {
    console.error(
      `Vowen PURL Guard setup failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exitCode = 1
  }
}

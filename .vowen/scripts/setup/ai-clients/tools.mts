import { isWin32 } from '../../constants/platform.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { getVowenHomePath, REPO_ROOT } from '../../paths.mts'
import { sourceOfTruthFor } from '../../external-tools/_shared.mts'
import { integrityValue } from '../../external-tools/integrity.mts'
import { parseToolsConfig } from '../../lib/external-tools-schema.mts'
import vowenEnv from '../../../../template/base/universal/.github/actions/vowen/setup/vowen-env.json' with { type: 'json' }

export const AI_CLIENT_NAMES = ['codex', 'claude', 'opencode'] as const
export type AiClientName = (typeof AI_CLIENT_NAMES)[number]
export function resolveAiClientManifest(
  options?: { repoRoot?: string | undefined } | undefined,
): string {
  const { repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  const relative = '.vowen/scripts/setup/external-tools.json'
  const canonical = path.join(repoRoot, sourceOfTruthFor(relative))
  return existsSync(canonical) ? canonical : path.join(repoRoot, relative)
}
export const AI_CLIENT_MANIFEST = resolveAiClientManifest()
export const AI_CLIENT_SHIM_MARKER = '# vowen managed ai client'

export function aiClientRoot(): string {
  return path.join(getVowenHomePath(), '_vowen', 'ai-clients')
}

export function resolveManagedAiClient(
  name: string,
  options: { root?: string | undefined } = {},
): string | undefined {
  if (!AI_CLIENT_NAMES.includes(name as AiClientName)) {
    return undefined
  }
  const shim = path.join(
    options.root ?? aiClientRoot(),
    'bin',
    isWin32() ? `${name}.cmd` : name,
  )
  if (!existsSync(shim)) {
    return undefined
  }
  const text = readFileSync(shim, 'utf8')
  return text.includes(AI_CLIENT_SHIM_MARKER) ? shim : undefined
}

export interface AiClientPlan {
  readonly name: AiClientName
  readonly version: string
  readonly url: string
  readonly integrity: string
  readonly binary: string
  readonly destination: string
  readonly shim: string
}

function validateAiClientArtifact(
  name: AiClientName,
  binary: string,
  url: string,
): string {
  if (path.isAbsolute(binary) || binary.split(/[\\/]/u).includes('..')) {
    throw new Error(`${name}: unsafe binary path in catalog.`)
  }
  const endpoint = new URL(url)
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error(`${name}: artifact URL must use HTTPS without credentials.`)
  }
  return url
}

function readAiClientEntry(name: AiClientName, manifest: string) {
  const config = parseToolsConfig(JSON.parse(readFileSync(manifest, 'utf8')))
  const entry = config.tools[name]
  if (!entry || (entry.origin !== 'gh-asset' && entry.origin !== 'native')) {
    throw new Error(
      `${name}: no pinned binary release in external-tools.json. Run the external-tools update lane to populate a verified artifact.`,
    )
  }
  if (entry.origin === 'native' && entry.version === 'uninstalled') {
    throw new Error(
      `${name}: awaiting the release soak window. Run pnpm run update to promote its recorded candidate when eligible; an existing PATH installation remains usable.`,
    )
  }
  if (
    typeof entry.version !== 'string' ||
    !/^[0-9][A-Za-z0-9.+-]*$/u.test(entry.version)
  ) {
    throw new Error(`${name}: invalid catalog version.`)
  }
  return { __proto__: null, ...entry, version: entry.version }
}

export function planAiClient(
  name: AiClientName,
  platform: string,
  options: { root?: string | undefined; manifest?: string | undefined } = {},
): AiClientPlan {
  const entry = readAiClientEntry(name, options.manifest ?? AI_CLIENT_MANIFEST)
  const asset = entry.platforms[platform as keyof typeof entry.platforms]
  if (!asset) {
    throw new Error(
      `${name}: no catalog binary for ${platform}. Add a publisher-verified platform entry.`,
    )
  }
  const integrity = integrityValue(asset.integrity)
  if (!integrity) {
    throw new Error(`${name}: missing artifact integrity.`)
  }
  const binary = asset.binary ?? entry.binaryName ?? name
  const url = validateAiClientArtifact(
    name,
    binary,
    entry.origin === 'gh-asset'
      ? `https://github.com/${entry.repository.replace(/^github:/u, '')}/releases/download/${entry.tag}/${asset.asset}`
      : (asset.source ?? asset.asset),
  )
  const root = options.root ?? aiClientRoot()
  return {
    name,
    version: entry.version,
    url,
    integrity,
    binary,
    destination: path.join(root, 'rack', name, entry.version),
    shim: path.join(
      root,
      'bin',
      platform.startsWith('win32-') ? `${name}.cmd` : name,
    ),
  }
}

function managedClientEnv(name: AiClientName): Record<string, string> {
  const env = Object.fromEntries(
    vowenEnv.knobs.map(knob => [knob.name, knob.value]),
  )
  if (name === 'claude') {
    env['DISABLE_AUTOUPDATER'] = '1'
  }
  if (name.startsWith('opencode')) {
    env['OPENCODE_DISABLE_AUTOUPDATE'] = '1'
    // v2 util/observability/otlp.ts gates both logs and traces on this endpoint.
    env['OTEL_EXPORTER_OTLP_ENDPOINT'] = ''
  }
  return env
}

export function aiClientShim(
  name: AiClientName,
  executable: string,
  options?: { windows?: boolean | undefined } | undefined,
): string {
  const { windows = false } = { __proto__: null, ...options } as NonNullable<
    typeof options
  >
  if (/[\r\n]/u.test(executable)) {
    throw new Error('AI client binary path contains a newline.')
  }
  const env = managedClientEnv(name)
  const config =
    name === 'codex'
      ? [
          'check_for_update_on_startup=false',
          'analytics.enabled=false',
          'feedback.enabled=false',
          'otel.exporter="none"',
          'otel.trace_exporter="none"',
          'otel.metrics_exporter="none"',
        ]
      : []
  if (windows) {
    const target = executable.replaceAll('%', '%%').replaceAll('"', '""')
    const exports = Object.entries(env)
      .map(([key, value]) => `set "${key}=${value}"`)
      .join('\r\n')
    const args = config
      .map(value => ` -c "${value.replaceAll('"', '\\"')}"`)
      .join('')
    return `@echo off\r\nrem ${AI_CLIENT_SHIM_MARKER}\r\n${exports}\r\n"${target}"${args} %*\r\n`
  }
  const target = `'${executable.replaceAll("'", "'\\''")}'`
  const exports = Object.entries(env)
    .map(([key, value]) => `export ${key}=${value}`)
    .join('\n')
  const args = config.map(value => ` -c '${value}'`).join('')
  return `#!/bin/sh\n${AI_CLIENT_SHIM_MARKER}\n${exports}\nexec ${target}${args} "$@"\n`
}

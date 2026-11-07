import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { TONE_SETTINGS_PATH } from '../../paths.mts'

import type { ToneConfig, ToneMode, ToneSurface } from './types.mts'

const MODES = new Set<ToneMode>(['advisory', 'manual', 'off', 'shadow'])
const SURFACES = new Set<ToneSurface>([
  'agent-reply',
  'documentation',
  'github-issue-body',
  'github-pr-body',
])

export function toneSettingsPath(): string {
  return TONE_SETTINGS_PATH
}

export function readToneConfig(
  options?: { file?: string | undefined } | undefined,
): ToneConfig {
  const configuration = { __proto__: null, ...options }
  const { file = toneSettingsPath() } = configuration

  try {
    return parseToneConfig(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return offToneConfig()
    }
    return offToneConfig()
  }
}

export function writeDefaultToneConfig(
  options?: { file?: string | undefined } | undefined,
): void {
  const configuration = { __proto__: null, ...options }
  const { file = toneSettingsPath() } = configuration

  mkdirSync(path.dirname(file), { mode: 0o700, recursive: true })
  try {
    readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
    writeFileSync(file, `${JSON.stringify(offToneConfig(), undefined, 2)}\n`, {
      mode: 0o600,
    })
  }
}

export function offToneConfig(): ToneConfig {
  return {
    externalTransmissionAccepted: false,
    settingsVersion: '1',
    surfaces: {},
  }
}

function parseToneConfig(value: unknown): ToneConfig {
  if (!isPlainObject(value)) {
    return offToneConfig()
  }
  const surfaces: Partial<Record<ToneSurface, ToneMode>> = Object.create(null)
  if (isPlainObject(value['surfaces'])) {
    for (const [surface, mode] of Object.entries(value['surfaces'])) {
      if (SURFACES.has(surface as ToneSurface) && MODES.has(mode as ToneMode)) {
        surfaces[surface as ToneSurface] = mode as ToneMode
      }
    }
  }
  return {
    externalTransmissionAccepted:
      value['externalTransmissionAccepted'] === true,
    externalTransmissionScope:
      value['externalTransmissionScope'] === 'user' ? 'user' : undefined,
    settingsVersion:
      typeof value['settingsVersion'] === 'string'
        ? value['settingsVersion']
        : '1',
    surfaces,
  }
}

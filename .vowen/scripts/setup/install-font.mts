#!/usr/bin/env node

import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { spawnSync } from '../process/child-process.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Install bundled VowenMonoMasked fonts (SIL OFL 1.1) into the local user font directory.',
  help: 'Usage: node .vowen/scripts/setup/install-font.mts [--json]',
  json: 'result',
  intents: ['install vowen font', 'install vowen mono masked font'],
}

export const FONT_FILES = [
  'VowenMonoMasked[wght].ttf',
  'VowenMonoMasked-Italic[wght].ttf',
] as const

export const FONT_SOURCE_DIR = path.join(
  REPO_ROOT,
  'assets',
  'fonts',
  'vowen-mono-masked',
)

export function userFontDir(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Fonts')
  }
  if (platform === 'win32') {
    const localAppData =
      env['LOCALAPPDATA'] || path.join(homeDir, 'AppData', 'Local')
    return path.join(localAppData, 'Microsoft', 'Windows', 'Fonts')
  }
  const xdgDataHome =
    env['XDG_DATA_HOME'] || path.join(homeDir, '.local', 'share')
  return path.join(xdgDataHome, 'fonts', 'vowen-mono-masked')
}

export function installVowenFont(options?: {
  sourceDir?: string | undefined
  targetDir?: string | undefined
  platform?: NodeJS.Platform | undefined
}): { installed: string[]; targetDir: string } {
  const sourceDir = options?.sourceDir ?? FONT_SOURCE_DIR
  const platform = options?.platform ?? process.platform
  const targetDir = options?.targetDir ?? userFontDir(platform)
  mkdirSync(targetDir, { recursive: true })
  const installed: string[] = []
  for (const file of FONT_FILES) {
    const src = path.join(sourceDir, file)
    if (!existsSync(src)) {
      throw new Error(`Missing font asset: ${src}`)
    }
    const dst = path.join(targetDir, file)
    copyFileSync(src, dst)
    installed.push(dst)
  }
  if (platform === 'linux') {
    spawnSync('fc-cache', ['-f', targetDir], { stdio: 'ignore' })
  }
  return { installed, targetDir }
}

export function main(): number {
  const { installed, targetDir } = installVowenFont()
  logger.log(
    `Installed ${installed.length} Vowen Mono Masked font files to ${targetDir}.`,
  )
  logger.log(
    'Select "Vowen Mono Masked" in your terminal or editor font settings.',
  )
  return 0
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}

import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { AI_SOURCE_RELATIVE_DIR } from './ai.mts'
import { REPO_ROOT } from './runtime.mts'
import {
  resolveGoogleChromeUserDataDir,
  KEEL_CHROME_PROFILE_DIR,
} from './ai/browser/bridge/runtime.mts'
export { KEEL_CHROME_PROFILE_DIR } from './ai/browser/bridge/runtime.mts'
export { resolveGoogleChromeUserDataDir } from './ai/browser/bridge/runtime.mts'
export {
  BROWSER_BRIDGE_LAST_FAILURE,
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  BROWSER_BRIDGE_LOCAL_APP,
  BROWSER_BRIDGE_LOCAL_EXTENSION,
  BROWSER_BRIDGE_LOCAL_MANIFEST,
  BROWSER_BRIDGE_LOCAL_RECEIPT,
  BROWSER_BRIDGE_LOCAL_ROOT,
  BROWSER_BRIDGE_RECEIPT_RELATIVE_PATH,
  BROWSER_BRIDGE_RUNTIME_DIR,
} from './ai/browser/bridge/runtime.mts'

export const BROWSER_JEV_SOURCE_RELATIVE_DIR = `${AI_SOURCE_RELATIVE_DIR}/browser/agent/jev`
export const BROWSER_JEV_SOURCE_DIR = path.join(
  REPO_ROOT,
  BROWSER_JEV_SOURCE_RELATIVE_DIR,
)

export const KEEL_BROWSER_DEVTOOLS_ACTIVE_PORT_PATH = path.join(
  KEEL_CHROME_PROFILE_DIR,
  'DevToolsActivePort',
)

export const ONEPASSWORD_CHROME_EXTENSION_DIR = findOnePasswordChromeExtension()

function findOnePasswordChromeExtension(): string | undefined {
  const chromeDataRoots = [
    resolveGoogleChromeUserDataDir(os.homedir()),
    path.join(
      os.homedir(),
      'AppData',
      'Local',
      'Google',
      'Chrome',
      'User Data',
    ),
    path.join(os.homedir(), '.config', 'google-chrome'),
  ]
  for (
    let rootIndex = 0, { length: rootCount } = chromeDataRoots;
    rootIndex < rootCount;
    rootIndex += 1
  ) {
    const chromeDataRoot = chromeDataRoots[rootIndex]!
    if (!existsSync(chromeDataRoot)) {
      continue
    }
    let profileNames: string[]
    try {
      profileNames = readdirSync(chromeDataRoot, { withFileTypes: true })
        .filter(entry => {
          if (!entry.isDirectory()) {
            return false
          }
          // Match Chrome's default profile and numbered secondary profiles.
          return /^(?:Default|Profile \d+)$/u.test(entry.name)
        })
        .map(entry => entry.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue
      }
      throw error
    }
    for (
      let profileIndex = 0, { length: profileCount } = profileNames;
      profileIndex < profileCount;
      profileIndex += 1
    ) {
      const extensionRoot = path.join(
        chromeDataRoot,
        profileNames[profileIndex]!,
        'Extensions',
        'aeblfdkhhhdcdjpifhhbdiojplfjncoa',
      )
      if (!existsSync(extensionRoot)) {
        continue
      }
      const versions = readdirSync(extensionRoot).toSorted()
      const extensionPath = path.join(extensionRoot, versions.at(-1) ?? '')
      if (existsSync(path.join(extensionPath, 'manifest.json'))) {
        return extensionPath
      }
    }
  }
  return undefined
}

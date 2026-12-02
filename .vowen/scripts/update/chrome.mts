import path from 'node:path'

import { parseChecksumFile } from '../../../template/base/universal/.github/actions/vowen/_shared/verify-integrity-provenance.mts'

import {
  CHROME_PACKAGES_URL,
  chromeAssetUrl,
  chromeChannel,
  fetchChromeText,
} from '../external-tools/chrome.mts'
import type { ChromeTool } from '../external-tools/chrome.mts'
import {
  curlSha512,
  hexToSri,
  main as updateExternalTools,
} from '../external-tools/update.mts'
import { getScriptArgs } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const CHROME_TOOLS = ['google-chrome-beta', 'google-chrome-stable'] as const

export async function verifyChromeCandidate(
  name: string,
  tool: ChromeTool,
  options?:
    | {
        fetchText?: ((url: string) => Promise<string>) | undefined
        hashAsset?: ((url: string) => string | undefined) | undefined
      }
    | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options }
  const channel = chromeChannel(name)
  const platform = tool.platforms['linux-x64']
  const expectedAsset = channel
    ? chromeAssetUrl(channel, tool.version)
    : undefined
  const integrity = platform?.integrity
  if (
    expectedAsset === undefined ||
    platform?.asset !== expectedAsset ||
    (typeof integrity === 'object'
      ? integrity.src !== CHROME_PACKAGES_URL ||
        !/^sha256-[a-f0-9]{64}$/.test(integrity.value)
      : !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))
  ) {
    throw new Error(
      `Chrome candidate metadata is invalid for ${name} ${tool.version}. Where: linux-x64 asset and integrity. Saw a mismatched asset or provenance record; expected the exact Google package URL and Packages checksum. Rebuild the candidate from Chrome version history.`,
    )
  }
  if (typeof integrity === 'string') {
    const measured = (opts.hashAsset ?? curlSha512)(platform.asset)
    if (!measured || hexToSri(measured) !== integrity) {
      throw new Error(
        `Chrome candidate integrity is invalid for ${name} ${tool.version}. Where: ${platform.asset}. Saw ${integrity}; expected the measured SHA-512 digest. Refresh the candidate from the official download.`,
      )
    }
    return
  }
  const packages = await (opts.fetchText ?? fetchChromeText)(integrity.src)
  const filename = path.posix.basename(new URL(platform.asset).pathname)
  const actual = `sha256-${parseChecksumFile(packages, { assetFilename: filename })}`
  if (actual !== integrity.value) {
    throw new Error(
      `Chrome candidate integrity is invalid for ${name} ${tool.version}. Where: ${integrity.src}. Saw ${integrity.value}; expected ${actual}. Refresh the candidate from the current Google Packages index.`,
    )
  }
}

export async function updateChromePins(
  options: {
    argv?: readonly string[] | undefined
    update?: ((argv: readonly string[]) => Promise<number>) | undefined
  } = {},
): Promise<number> {
  const { argv = getScriptArgs(), update = updateExternalTools } = options
  let apply = true
  for (const arg of argv) {
    if (arg === '--dry-run') {
      apply = false
    } else {
      throw new Error(
        `Unknown Chrome update argument ${arg}. Where: update:chrome. Saw an unsupported flag; expected --dry-run. Remove the flag and retry.`,
      )
    }
  }
  let exitCode = 0
  for (const name of CHROME_TOOLS) {
    const code = await update([...(apply ? ['--apply'] : []), '--tool', name])
    if (code !== 0) {
      exitCode = code
    }
  }
  return exitCode
}

async function main(): Promise<number> {
  return updateChromePins()
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'updates the pinned Google Chrome channels used by the odai Playwright driver',
  help: `Usage: node .vowen/scripts/update/chrome.mts [flags]
  --dry-run  plan updates without writing`,
  json: 'result',
}

if (import.meta.main) {
  runMain(() => main(), SCRIPT_META)
}

import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { getCopyLeftLicenses } from '../../../catalog/utilities/constants/licenses.mjs'
import { generateCacheKey } from '../../../catalog/utilities/dlx/cache.mjs'
import {
  isPnpmFrozenLockfileFlag,
  isPnpmIgnoreScriptsFlag,
  isPnpmInstallCommand,
} from '../../../catalog/utilities/eco/npm/pnpm/flags.mjs'
import { isNodeBinName } from '../../../catalog/utilities/exe/path/bin-kinds.mjs'
import { withEnvSync } from '../../../catalog/utilities/env/rewire.mjs'
import { getBazelDownloadUrl } from '../../../catalog/utilities/external-tools/bazel/asset-names.mjs'
import { getAdoptiumDownloadUrl } from '../../../catalog/utilities/external-tools/jre/asset-names.mjs'
import { getSbtDownloadUrl } from '../../../catalog/utilities/external-tools/sbt/asset-names.mjs'
import {
  getDefaultLogger,
  Logger,
} from '../../../catalog/utilities/logger/browser.mjs'
import { isPerfEnabled } from '../../../catalog/utilities/perf/enabled.mjs'
import { resolveBaseDelayMs } from '../../../catalog/utilities/releases/github-retry-config.mjs'
import {
  peekDefaultSpinner,
  setDefaultSpinner,
} from '../../../catalog/utilities/spinner/default-state.mjs'

it('memoizes copied API defaults and retains explicitly supplied spinner identity', () => {
  const licenses = getCopyLeftLicenses()
  expect(licenses.has('GPL-3.0-only')).toBe(true)
  expect(licenses.has('MIT')).toBe(false)
  expect(getCopyLeftLicenses()).toBe(licenses)
  const logger = getDefaultLogger()
  expect(logger).toBeInstanceOf(Logger)
  expect(getDefaultLogger()).toBe(logger)
  const original = peekDefaultSpinner()
  const spinner = { isSpinning: false }
  try {
    setDefaultSpinner(spinner)
    expect(peekDefaultSpinner()).toBe(spinner)
  } finally {
    setDefaultSpinner(original)
  }
})

it.each(['tool@1.0.0', 'tool@2.0.0', '@scope/tool@1.0.0'])(
  'hashes complete caller package spec %s into the truncated SHA512 cache key',
  spec => {
    expect(generateCacheKey(spec)).toBe(
      createHash('sha512').update(spec).digest('hex').slice(0, 16),
    )
  },
)

it('classifies pnpm flags, install aliases and case insensitive Node basenames', () => {
  for (const value of ['--frozen-lockfile', '--no-frozen-lockfile']) {
    expect(isPnpmFrozenLockfileFlag(value)).toBe(true)
  }
  for (const value of ['--ignore-scripts', '--no-ignore-scripts']) {
    expect(isPnpmIgnoreScriptsFlag(value)).toBe(true)
  }
  for (const value of ['install', 'i']) {
    expect(isPnpmInstallCommand(value)).toBe(true)
  }
  expect(isPnpmFrozenLockfileFlag('--frozen-lockfile=true')).toBe(false)
  expect(isPnpmIgnoreScriptsFlag('--save')).toBe(false)
  expect(isPnpmInstallCommand('run')).toBe(false)
  expect(isNodeBinName('NODE')).toBe(true)
  expect(isNodeBinName('node')).toBe(true)
  expect(isNodeBinName('nodejs')).toBe(false)
})

it.each([
  { debug: undefined, delay: undefined, perf: false, milliseconds: 5000 },
  { debug: '', delay: 'not-a-number', perf: false, milliseconds: 5000 },
  { debug: 'perf,other', delay: '0', perf: true, milliseconds: 0 },
  { debug: 'other', delay: '123', perf: false, milliseconds: 123 },
])(
  'reads live scoped performance and retry environment values $debug/$delay',
  ({ debug, delay, perf, milliseconds }) => {
    withEnvSync(
      { DEBUG: debug, SOCKET_GITHUB_RETRY_BASE_DELAY_MS: delay },
      () => {
        expect(isPerfEnabled()).toBe(perf)
        expect(resolveBaseDelayMs()).toBe(milliseconds)
      },
    )
  },
)

it('builds release URLs for supplied supported targets and rejects unsupported targets without downloading', () => {
  expect(
    getBazelDownloadUrl({ version: '7.4.1', platformArch: 'darwin-arm64' }),
  ).toBe(
    'https://github.com/bazelbuild/bazel/releases/download/7.4.1/bazel-7.4.1-darwin-arm64',
  )
  expect(
    getBazelDownloadUrl({ version: '7.4.1', platformArch: 'unsupported' }),
  ).toBeUndefined()
  expect(getSbtDownloadUrl({ version: '1.10.7' })).toBe(
    'https://github.com/sbt/sbt/releases/download/v1.10.7/sbt-1.10.7.tgz',
  )
  expect(
    getAdoptiumDownloadUrl({ version: '21', platformArch: 'linux-x64' }),
  ).toBe(
    'https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse',
  )
  expect(
    getAdoptiumDownloadUrl({
      version: '21',
      platformArch: 'linux-x64',
      type: 'jdk',
      releaseType: 'ea',
    }),
  ).toBe(
    'https://api.adoptium.net/v3/binary/latest/21/ea/linux/x64/jdk/hotspot/normal/eclipse',
  )
  expect(
    getAdoptiumDownloadUrl({ version: '21', platformArch: 'unsupported' }),
  ).toBeUndefined()
})

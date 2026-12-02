import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { getCopyLeftLicenses } from '../../../packages/pasta/src/constants/licenses.mts'
import { generateCacheKey } from '../../../packages/pasta/src/dlx/cache.mts'
import {
  isPnpmFrozenLockfileFlag,
  isPnpmIgnoreScriptsFlag,
  isPnpmInstallCommand,
} from '../../../packages/pasta/src/eco/npm/pnpm/flags.mts'
import { isNodeBinName } from '../../../packages/pasta/src/exe/path/bin-kinds.mts'
import { withEnvSync } from '../../../packages/pasta/src/env/rewire.mts'
import { getBazelDownloadUrl } from '../../../packages/pasta/src/external-tools/bazel/asset-names.mts'
import { getAdoptiumDownloadUrl } from '../../../packages/pasta/src/external-tools/jre/asset-names.mts'
import { getSbtDownloadUrl } from '../../../packages/pasta/src/external-tools/sbt/asset-names.mts'
import {
  getDefaultLogger,
  Logger,
} from '../../../packages/pasta/src/logger/browser.mts'
import { isPerfEnabled } from '../../../packages/pasta/src/perf/enabled.mts'
import { resolveBaseDelayMs } from '../../../packages/pasta/src/releases/github-retry-config.mts'
import {
  peekDefaultSpinner,
  setDefaultSpinner,
} from '../../../packages/pasta/src/spinner/default-state.mts'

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

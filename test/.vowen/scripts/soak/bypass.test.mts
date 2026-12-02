import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { ScriptExit } from '../../../../.vowen/scripts/process/script-result.mts'

interface GateConfig {
  destDir: string
  override: { allowNonMember: boolean; reason: string | undefined }
  toolName: string
}

type GateVerdict =
  | { allowed: true; note: string | undefined }
  | { allowed: false; message: string }

interface BypassMockState {
  fetchCalls: Array<{ name: string; version: string }>
  fetchPackagePublishDate: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  gateCalls: GateConfig[]
  gateWriteDest: (config: GateConfig) => GateVerdict
  isMainModuleResult: boolean
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
  setPaths: (repoRoot: string, yamlPath: string) => void
  stderr: string[]
  stdout: string[]
}

const MOCK_KEY = Symbol.for('vowen.soak.bypass.test.mocks')
const mockState: BypassMockState = {
  fetchCalls: [],
  fetchPackagePublishDate: async () => undefined,
  gateCalls: [],
  gateWriteDest: () => ({ allowed: true, note: undefined }),
  isMainModuleResult: true,
  runMainCalls: [],
  scriptArgs: [],
  setPaths: () => {},
  stderr: [],
  stdout: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'soak/bypass.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const PUBLISH_DATE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'registry/publish-date.mts'),
).href
const MEMBERSHIP_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'member/vowen-membership.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?soak-bypass-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `${PATHS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.soak.bypass.test.mocks')]
export let REPO_ROOT = ''
export let PNPM_WORKSPACE_YAML = ''
state.setPaths = (repoRoot, yamlPath) => {
  REPO_ROOT = repoRoot
  PNPM_WORKSPACE_YAML = yamlPath
}
`,
  ],
  [
    `${PUBLISH_DATE_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.soak.bypass.test.mocks')]
export async function fetchPackagePublishDate(name, version) {
  state.fetchCalls.push({ name, version })
  return state.fetchPackagePublishDate(name, version)
}
`,
  ],
  [
    `${MEMBERSHIP_URL}${MOCK_QUERY}`,
    `
export { parseNonMemberOverride } from ${JSON.stringify(MEMBERSHIP_URL)}
const state = globalThis[Symbol.for('vowen.soak.bypass.test.mocks')]
export function gateWriteDest(config) {
  state.gateCalls.push(config)
  return state.gateWriteDest(config)
}
`,
  ],
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.soak.bypass.test.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function writeScriptStderr(chunk) {
  state.stderr.push(String(chunk))
  return true
}
export function writeScriptStdout(chunk) {
  state.stdout.push(String(chunk))
  return true
}
`,
  ],
  [
    `${IS_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.soak.bypass.test.mocks')]
export function isMainModule() {
  return state.isMainModuleResult
}
`,
  ],
  [
    `${RUN_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.soak.bypass.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPERS.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPERS.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { addDaysIso, appendNpmrcExcludeLine, main, parseSpec, spliceSoakEntry } =
  await import('../../../../.vowen/scripts/soak/bypass.mts')

describe('soak bypass', () => {
  const initialArgv = [...process.argv]
  const initialExitCode = process.exitCode

  beforeEach(() => {
    process.argv = ['node', 'bypass.mts']
    process.exitCode = undefined
    mockState.fetchCalls = []
    mockState.fetchPackagePublishDate = async () => undefined
    mockState.gateCalls = []
    mockState.gateWriteDest = () => ({ allowed: true, note: undefined })
    mockState.scriptArgs = []
    mockState.setPaths('', '')
    mockState.stderr = []
    mockState.stdout = []
  })

  afterEach(() => {
    process.argv = [...initialArgv]
    process.exitCode = initialExitCode
  })

  it('registers entrypoint with runMain when loaded as main module', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    const meta = entry.meta as { describe: string; help: string; json: string }
    assert.match(meta.describe, /minimumReleaseAgeExclude/)
    assert.match(meta.help, /<pkg>@<version>/)
    assert.equal(meta.json, 'result')

    await assert.rejects(
      async () => {
        await (entry.fn as () => Promise<void>)()
      },
      err => err instanceof ScriptExit && err.exitCode === 1,
    )
    assert.match(mockState.stderr.join(''), /Usage: node/)
  })

  describe('parseSpec', () => {
    it('parses unscoped and scoped package@version specs', () => {
      assert.deepEqual(parseSpec('compromise@14.15.1'), {
        name: 'compromise',
        version: '14.15.1',
      })
      assert.deepEqual(parseSpec('@scope/pkg@1.2.3-beta.1'), {
        name: '@scope/pkg',
        version: '1.2.3-beta.1',
      })
    })

    it('returns undefined for missing or incomplete specs', () => {
      assert.equal(parseSpec(''), undefined)
      assert.equal(parseSpec('compromise'), undefined)
      assert.equal(parseSpec('@scope/pkg'), undefined)
      assert.equal(parseSpec('compromise@'), undefined)
      assert.equal(parseSpec('@scope/pkg@'), undefined)
      assert.equal(parseSpec('@1.0.0'), undefined)
    })
  })

  describe('addDaysIso', () => {
    it('adds days in UTC and formats YYYY-MM-DD', () => {
      assert.equal(addDaysIso('2026-01-28', 7), '2026-02-04')
      assert.equal(addDaysIso('2026-12-28', 7), '2027-01-04')
    })
  })

  describe('spliceSoakEntry', () => {
    it('returns content unchanged when already excluded under any quoting', () => {
      const singleQuoted = [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        "  - 'compromise@14.15.1'",
        '',
      ].join('\n')
      assert.equal(
        spliceSoakEntry(
          singleQuoted,
          { name: 'compromise', version: '14.15.1' },
          '2026-05-01',
          '2026-05-08',
        ),
        singleQuoted,
      )

      const unquotedScoped = [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        '  - @scope/pkg.name@1.0.0+build.1',
      ].join('\n')
      assert.equal(
        spliceSoakEntry(
          unquotedScoped,
          { name: '@scope/pkg.name', version: '1.0.0+build.1' },
          '2026-05-01',
          '2026-05-08',
        ),
        unquotedScoped,
      )
    })

    it('appends to an existing minimumReleaseAgeExclude block before the next top-level key', () => {
      const yaml = [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        "  - 'existing@1.0.0'",
        'catalog:',
        '  existing: 1.0.0',
      ].join('\n')

      assert.equal(
        spliceSoakEntry(
          yaml,
          { name: 'compromise', version: '14.15.1' },
          '2026-05-01',
          '2026-05-08',
        ),
        [
          'minimumReleaseAge: 10080',
          'minimumReleaseAgeExclude:',
          "  - 'existing@1.0.0'",
          '  # published: 2026-05-01 | removable: 2026-05-08',
          "  - 'compromise@14.15.1'",
          'catalog:',
          '  existing: 1.0.0',
        ].join('\n'),
      )
    })

    it('creates minimumReleaseAgeExclude after minimumReleaseAge when block is absent', () => {
      const yaml = [
        'packages:',
        "  - 'packages/*'",
        'minimumReleaseAge: 10080',
      ].join('\n')
      assert.equal(
        spliceSoakEntry(
          yaml,
          { name: '@scope/pkg', version: '2.0.0' },
          '2026-05-01',
          '2026-05-08',
        ),
        [
          'packages:',
          "  - 'packages/*'",
          'minimumReleaseAge: 10080',
          'minimumReleaseAgeExclude:',
          '  # published: 2026-05-01 | removable: 2026-05-08',
          "  - '@scope/pkg@2.0.0'",
        ].join('\n'),
      )
    })

    it('returns undefined when minimumReleaseAge anchor is missing', () => {
      assert.equal(
        spliceSoakEntry(
          'packages:\n  - packages/*\n',
          { name: 'compromise', version: '14.15.1' },
          '2026-05-01',
          '2026-05-08',
        ),
        undefined,
      )
    })
  })

  describe('appendNpmrcExcludeLine', () => {
    it('is a no-op when .npmrc does not exist', t => {
      const dir = mkdtempSync(
        path.join(os.tmpdir(), 'vowen-soak-npmrc-missing-'),
      )
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      appendNpmrcExcludeLine(dir, 'compromise')
      assert.equal(existsSync(path.join(dir, '.npmrc')), false)
    })

    it('is a no-op when exclude line is already present', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-npmrc-dup-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const npmrcPath = path.join(dir, '.npmrc')
      const initial =
        'min-release-age=7\r\nmin-release-age-exclude[]=compromise\r\n'
      writeFileSync(npmrcPath, initial)

      appendNpmrcExcludeLine(dir, 'compromise')
      assert.equal(readFileSync(npmrcPath, 'utf8'), initial)
    })

    it('appends line cleanly with or without a trailing newline', t => {
      const dir = mkdtempSync(
        path.join(os.tmpdir(), 'vowen-soak-npmrc-append-'),
      )
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const npmrcPath = path.join(dir, '.npmrc')
      writeFileSync(npmrcPath, 'min-release-age=7')
      appendNpmrcExcludeLine(dir, 'compromise')
      assert.equal(
        readFileSync(npmrcPath, 'utf8'),
        'min-release-age=7\n# local soak-bypass (ephemeral — the sync regenerates this file)\nmin-release-age-exclude[]=compromise\n',
      )

      appendNpmrcExcludeLine(dir, '@scope/pkg')
      assert.equal(
        readFileSync(npmrcPath, 'utf8'),
        'min-release-age=7\n# local soak-bypass (ephemeral — the sync regenerates this file)\nmin-release-age-exclude[]=compromise\n# local soak-bypass (ephemeral — the sync regenerates this file)\nmin-release-age-exclude[]=@scope/pkg\n',
      )
    })
  })

  describe('main', () => {
    it('aborts with usage on invalid spec', async () => {
      process.argv = ['node', 'bypass.mts', 'invalid-spec']
      await assert.rejects(
        () => main(),
        err => err instanceof ScriptExit && err.exitCode === 1,
      )
      assert.match(mockState.stderr.join(''), /Usage: node/)
    })

    it('aborts when membership write gate refuses destination', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-gate-deny-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      mockState.setPaths(dir, path.join(dir, 'pnpm-workspace.yaml'))
      mockState.gateWriteDest = () => ({
        allowed: false,
        message: '[soak-bypass] Refused: destination is not a vowen member.',
      })

      process.argv = ['node', 'bypass.mts', 'compromise@14.15.1']
      await assert.rejects(
        () => main(),
        err => err instanceof ScriptExit && err.exitCode === 1,
      )
      assert.equal(mockState.gateCalls[0]?.destDir, dir)
      assert.equal(mockState.gateCalls[0]?.toolName, 'soak-bypass')
      assert.match(mockState.stderr.join(''), /Refused: destination/)
    })

    it('aborts when registry publish date is unavailable and logs non-member override note', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-no-date-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      mockState.setPaths(dir, path.join(dir, 'pnpm-workspace.yaml'))
      mockState.scriptArgs = [
        'compromise@14.15.1',
        '--allow-non-member',
        '--reason',
        'local test',
      ]
      mockState.gateWriteDest = config => ({
        allowed: true,
        note: `[${config.toolName}] WARNING: non-member override (${config.override.reason})`,
      })
      mockState.fetchPackagePublishDate = async () => undefined

      process.argv = ['node', 'bypass.mts', 'compromise@14.15.1']
      await assert.rejects(
        () => main(),
        err => err instanceof ScriptExit && err.exitCode === 1,
      )
      const stderr = mockState.stderr.join('')
      assert.match(stderr, /WARNING: non-member override \(local test\)/)
      assert.match(stderr, /compromise@14\.15\.1 not found on npm/)
    })

    it('aborts when pnpm-workspace.yaml has no minimumReleaseAge anchor', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-no-anchor-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const yamlPath = path.join(dir, 'pnpm-workspace.yaml')
      writeFileSync(yamlPath, 'packages:\n  - packages/*\n')
      mockState.setPaths(dir, yamlPath)
      mockState.fetchPackagePublishDate = async () => '2026-05-01'

      process.argv = ['node', 'bypass.mts', 'compromise@14.15.1']
      await assert.rejects(
        () => main(),
        err => err instanceof ScriptExit && err.exitCode === 1,
      )
      assert.match(mockState.stderr.join(''), /no `minimumReleaseAge:` anchor/)
    })

    it('exits 0 with no-change message when package is already soak-excluded', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-already-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const yamlPath = path.join(dir, 'pnpm-workspace.yaml')
      const initial = [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        "  - 'compromise@14.15.1'",
        '',
      ].join('\n')
      writeFileSync(yamlPath, initial)
      mockState.setPaths(dir, yamlPath)
      mockState.fetchPackagePublishDate = async () => '2026-05-01'

      process.argv = ['node', 'bypass.mts', 'compromise@14.15.1']
      await main()
      assert.equal(process.exitCode, 0)
      assert.equal(readFileSync(yamlPath, 'utf8'), initial)
      assert.match(
        mockState.stdout.join(''),
        /already soak-excluded — no change/,
      )
    })

    it('splices entry, mirrors .npmrc through mirror lock, and prints follow-up', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-add-'))
      t.after(() => {
        for (const file of ['pnpm-workspace.yaml', '.npmrc']) {
          const p = path.join(dir, file)
          if (existsSync(p)) {
            chmodSync(p, 0o644)
          }
        }
        rmSync(dir, { recursive: true, force: true })
      })
      const yamlPath = path.join(dir, 'pnpm-workspace.yaml')
      const npmrcPath = path.join(dir, '.npmrc')
      writeFileSync(yamlPath, 'minimumReleaseAge: 10080\n')
      writeFileSync(npmrcPath, 'min-release-age=7\n')
      chmodSync(yamlPath, 0o444)
      chmodSync(npmrcPath, 0o444)

      mockState.setPaths(dir, yamlPath)
      mockState.fetchPackagePublishDate = async () => '2026-05-01'

      process.argv = ['node', 'bypass.mts', '@scope/pkg@1.2.3']
      await main()

      assert.equal(process.exitCode, 0)
      assert.deepEqual(mockState.fetchCalls, [
        { name: '@scope/pkg', version: '1.2.3' },
      ])
      assert.equal(
        readFileSync(yamlPath, 'utf8'),
        [
          'minimumReleaseAge: 10080',
          'minimumReleaseAgeExclude:',
          '  # published: 2026-05-01 | removable: 2026-05-08',
          "  - '@scope/pkg@1.2.3'",
          '',
        ].join('\n'),
      )
      assert.equal(
        readFileSync(npmrcPath, 'utf8'),
        [
          'min-release-age=7',
          '# local soak-bypass (ephemeral — the sync regenerates this file)',
          'min-release-age-exclude[]=@scope/pkg',
          '',
        ].join('\n'),
      )
      // Mirror lock preserved 0o444 on both files.
      assert.equal(statSync(yamlPath).mode & 0o777, 0o444)
      assert.equal(statSync(npmrcPath).mode & 0o777, 0o444)

      const stdout = mockState.stdout.join('')
      assert.match(
        stdout,
        /added @scope\/pkg@1\.2\.3 to minimumReleaseAgeExclude/,
      )
      assert.match(stdout, /published: 2026-05-01 \| removable: 2026-05-08/)
      assert.match(stdout, /mirrored '@scope\/pkg' into \.npmrc/)
    })
  })
})

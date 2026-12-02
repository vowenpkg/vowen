import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildSpec,
  parseAssetChecksums,
  renderFormula,
} from '../../../.vowen/scripts/brew-publish.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const BREW_PUBLISH_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/brew-publish.mts',
)
const SHA_ARM = 'a'.repeat(64)
const SHA_INTEL = 'b'.repeat(64)

interface SpawnLogEntry {
  args: string[]
  command: string
  cwd: string | undefined
}

function createCliHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-publish-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const spawnLogPath = path.join(dir, 'spawns.jsonl')
  const authLogPath = path.join(dir, 'auth.jsonl')

  writeFileSync(
    hookPath,
    `import { appendFileSync, mkdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync, mkdirSync } from 'node:fs'
          import path from 'node:path'

          export async function spawn(command, args = [], options = {}) {
            const logPath = process.env.TEST_SPAWN_LOG
            if (logPath) {
              appendFileSync(
                logPath,
                JSON.stringify({ command, args, cwd: options.cwd }) + '\\\\n',
              )
            }
            if (command === 'git' && args[0] === 'clone') {
              const cloneTarget = args[4]
              if (
                !cloneTarget ||
                !path.isAbsolute(cloneTarget) ||
                cloneTarget.includes('://')
              ) {
                throw new Error(
                  'Unexpected git clone target: ' + String(cloneTarget),
                )
              }
              mkdirSync(path.join(cloneTarget, 'Formula'), { recursive: true })
            }
            if (process.env.TEST_GIT_FAIL_SUBCMD === args[0]) {
              throw new Error('git failed: ' + args[0])
            }
            if (command === 'git' && args[0] === 'diff') {
              return {
                code: 0,
                signal: null,
                stdout: process.env.TEST_GIT_STAGED ?? '',
                stderr: '',
                process: {},
              }
            }
            return {
              code: 0,
              signal: null,
              stdout: '',
              stderr: '',
              process: {},
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/registry/gh-auth.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'

          export function assertGhAuth(config) {
            const logPath = process.env.TEST_AUTH_LOG
            if (logPath) {
              appendFileSync(logPath, JSON.stringify(config) + '\\\\n')
            }
            if (process.env.TEST_GH_AUTH_FAIL === '1') {
              throw new Error('gh auth failed')
            }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runCli = (
    args: string[],
    envOverrides: Record<string, string | undefined> = {},
  ) => {
    writeFileSync(spawnLogPath, '')
    writeFileSync(authLogPath, '')
    const result = spawnSync(
      process.execPath,
      ['--import', hookPath, BREW_PUBLISH_PATH, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          TEST_AUTH_LOG: authLogPath,
          TEST_SPAWN_LOG: spawnLogPath,
          TMPDIR: dir,
          ...envOverrides,
        },
      },
    )
    const readJsonLines = <T,>(filePath: string): T[] => {
      const content = readFileSync(filePath, 'utf8').trim()
      if (!content) {
        return []
      }
      return content.split('\n').map(line => JSON.parse(line) as T)
    }
    return {
      authCalls: readJsonLines<{ flow: string; requiredScopes: string[] }>(
        authLogPath,
      ),
      dir,
      spawns: readJsonLines<SpawnLogEntry>(spawnLogPath),
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    }
  }

  return { runCli }
}

test('buildSpec applies defaults and forwards explicit metadata options', () => {
  const defaulted = buildSpec('vowen-cli', 'v1.2.3', 'vowenpkg/vowen', [
    `macos-arm=${SHA_ARM}`,
  ])
  assert.equal(defaulted.name, 'vowen-cli')
  assert.equal(defaulted.tag, 'v1.2.3')
  assert.equal(defaulted.version, '1.2.3')
  assert.equal(defaulted.releaseRepo, 'vowenpkg/vowen')
  assert.equal(defaulted.desc, 'vowen-cli — published by Vowen')
  assert.equal(defaulted.homepage, 'https://example.invalid')
  assert.equal(defaulted.license, 'PolyForm-Shield-1.0.0')
  assert.equal(defaulted.caveats, undefined)
  assert.deepEqual(
    defaulted.assets,
    parseAssetChecksums('vowen-cli', [`macos-arm=${SHA_ARM}`]),
  )

  const customized = buildSpec(
    'vowen-cli',
    'v2.0.0',
    'vowenpkg/vowen',
    [`macos-arm=${SHA_ARM}`, `linux-intel=${SHA_INTEL}`],
    {
      caveats: 'Run with care',
      desc: 'Custom CLI',
      homepage: 'https://vowen.example.test',
      license: 'MIT',
    },
  )
  assert.equal(customized.desc, 'Custom CLI')
  assert.equal(customized.homepage, 'https://vowen.example.test')
  assert.equal(customized.license, 'MIT')
  assert.equal(customized.caveats, 'Run with care')

  const rendered = renderFormula(customized)
  assert.match(rendered, /class VowenCli < Formula/u)
  assert.match(rendered, /desc "Custom CLI"/u)
  assert.match(rendered, /license "MIT"/u)
  assert.match(rendered, /Run with care/u)
})

test('CLI supports --describe and --help without side effects', t => {
  const { runCli } = createCliHarness(t)

  const described = runCli(['--describe'])
  assert.equal(described.status, 0)
  assert.match(described.stdout, /Homebrew formula/u)
  assert.equal(described.spawns.length, 0)

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0)
  assert.match(
    helped.stdout,
    /Usage: node \.vowen\/scripts\/brew-publish\.mts/u,
  )
  assert.equal(helped.spawns.length, 0)
})

test('CLI validates required options, tag format, license, and --sha entries', t => {
  const { runCli } = createCliHarness(t)

  const missingRequired = runCli(['--name', 'vowen-cli'])
  assert.equal(missingRequired.status, 1)
  assert.match(
    missingRequired.stderr,
    /--name, --tag, and --release-repo are required/u,
  )

  const badTag = runCli([
    '--name',
    'vowen-cli',
    '--tag',
    '1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
    '--sha',
    `macos-arm=${SHA_ARM}`,
  ])
  assert.equal(badTag.status, 1)
  assert.match(badTag.stderr, /--tag must look like vX\.Y\.Z, got "1\.2\.3"/u)

  const badLicense = runCli([
    '--name',
    'vowen-cli',
    '--tag',
    'v1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
    '--license',
    'GPL-3.0',
    '--sha',
    `macos-arm=${SHA_ARM}`,
  ])
  assert.equal(badLicense.status, 1)
  assert.match(badLicense.stderr, /--license must be one of/u)

  const missingSha = runCli([
    '--name',
    'vowen-cli',
    '--tag',
    'v1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
  ])
  assert.equal(missingSha.status, 1)
  assert.match(
    missingSha.stderr,
    /at least one --sha <platform>=<hex> is required/u,
  )
})

test('CLI dry-run emits formula to stdout with and without --tap', t => {
  const { runCli } = createCliHarness(t)

  const withoutTap = runCli([
    '--name',
    'vowen-cli',
    '--tag',
    'v1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
    '--sha',
    `macos-arm=${SHA_ARM}`,
  ])
  assert.equal(withoutTap.status, 0)
  assert.match(withoutTap.stdout, /class VowenCli < Formula/u)
  assert.match(withoutTap.stdout, /\(no --tap: emitted only/u)
  assert.equal(withoutTap.authCalls.length, 0)
  assert.equal(withoutTap.spawns.length, 0)

  const withTapNoApply = runCli([
    '--name',
    'vowen-cli',
    '--tag',
    'v1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
    '--sha',
    `macos-arm=${SHA_ARM}`,
    '--tap',
    'jdalton/homebrew-tap',
    '--desc',
    'Custom desc',
    '--homepage',
    'https://vowen.example.test',
    '--license',
    'Apache-2.0',
    '--caveats',
    'Note one',
  ])
  assert.equal(withTapNoApply.status, 0)
  assert.match(withTapNoApply.stdout, /desc "Custom desc"/u)
  assert.match(withTapNoApply.stdout, /license "Apache-2\.0"/u)
  assert.doesNotMatch(withTapNoApply.stdout, /no --tap: emitted only/u)
  assert.equal(withTapNoApply.authCalls.length, 0)
  assert.equal(withTapNoApply.spawns.length, 0)
})

test('CLI --apply --tap skips commit/push when formula is unchanged and pushes when changed', t => {
  const { runCli } = createCliHarness(t)
  const baseArgs = [
    '--name',
    'vowen-cli',
    '--tag',
    'v1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
    '--sha',
    `macos-arm=${SHA_ARM}`,
    '--tap',
    'jdalton/homebrew-tap',
    '--apply',
  ]

  const unchanged = runCli(baseArgs, { TEST_GIT_STAGED: '' })
  assert.equal(unchanged.status, 0)
  assert.deepEqual(unchanged.authCalls, [
    { flow: 'brew:publish', requiredScopes: [] },
  ])
  assert.deepEqual(
    unchanged.spawns.map(entry => entry.args[0]),
    ['clone', 'add', 'diff'],
  )
  assert.match(
    unchanged.stdout,
    /Formula\/vowen-cli\.rb already current in jdalton\/homebrew-tap/u,
  )

  const changed = runCli(baseArgs, {
    TEST_GIT_STAGED: 'Formula/vowen-cli.rb\n',
  })
  assert.equal(changed.status, 0)
  assert.deepEqual(
    changed.spawns.map(entry => entry.args[0]),
    ['clone', 'add', 'diff', 'commit', 'push'],
  )
  const cloneTarget = changed.spawns[0]?.args[4] ?? ''
  assert.ok(cloneTarget.startsWith(changed.dir + path.sep))
  assert.deepEqual(changed.spawns[0]?.args, [
    'clone',
    '--depth',
    '1',
    'https://github.com/jdalton/homebrew-tap.git',
    cloneTarget,
  ])
  assert.deepEqual(changed.spawns[3]?.args, [
    'commit',
    '-m',
    'vowen-cli v1.2.3',
  ])
  assert.deepEqual(changed.spawns[4]?.args, ['push', 'origin', 'main'])
  assert.match(
    changed.stdout,
    /Formula\/vowen-cli\.rb pushed to jdalton\/homebrew-tap/u,
  )
  assert.equal(existsSync(cloneTarget), false)
  assert.equal(existsSync(path.join(REPO_ROOT, 'https:')), false)
})

test('CLI --apply --tap handles auth failures and git failures cleanly', t => {
  const { runCli } = createCliHarness(t)
  const baseArgs = [
    '--name',
    'vowen-cli',
    '--tag',
    'v1.2.3',
    '--release-repo',
    'vowenpkg/vowen',
    '--sha',
    `macos-arm=${SHA_ARM}`,
    '--tap',
    'jdalton/homebrew-tap',
    '--apply',
  ]

  const authFailure = runCli(baseArgs, { TEST_GH_AUTH_FAIL: '1' })
  assert.equal(authFailure.status, 1)
  assert.match(authFailure.stderr, /gh auth failed/u)
  assert.equal(authFailure.spawns.length, 0)

  const cloneFailure = runCli(baseArgs, { TEST_GIT_FAIL_SUBCMD: 'clone' })
  assert.equal(cloneFailure.status, 1)
  assert.match(cloneFailure.stderr, /git failed: clone/u)
  assert.equal(cloneFailure.spawns.length, 1)
})

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  collectYamlFiles,
  findExcessiveAppTokenUses,
  findUnscopedAppTokenUses,
  main,
  runCheck,
} from '../../../../.vowen/scripts/check/app-tokens-are-scoped.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/check/app-tokens-are-scoped.mts',
)

function writeRepoFile(root: string, rel: string, content: string): string {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
  return full
}

function createTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-app-tokens-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function validCanonicalActionYaml(permissionsJson: string): string {
  return `name: Bot Token
inputs:
  client-id:
    required: true
  private-key:
    required: true
  repositories:
    required: true
  owner:
    required: false
runs:
  using: composite
  steps:
    - id: app-token
      shell: bash
      run: 'node "\${GITHUB_ACTION_PATH}/mint-app-installation-token.mjs"'
      env:
        APP_PRIVATE_KEY: \${{ inputs.private-key }}
        CLIENT_ID: \${{ inputs.client-id }}
        GITHUB_ACTION_PATH: \${{ github.action_path }}
        OWNER: \${{ inputs.owner || github.repository_owner }}
        PERMISSIONS: '${permissionsJson}'
        REPOSITORIES: \${{ inputs.repositories }}
`
}

function validRequestSigningWorkflow(): string {
  const defaultBranch =
    "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
  return `name: Request Apple Signing
on: workflow_dispatch
jobs:
  inspect:
    if: github.event_name == 'workflow_dispatch' && inputs.inspect_permissions && ${defaultBranch}
    steps:
      - id: inspect-pr
        shell: bash
        run: |
          umask 077
          GITHUB_OUTPUT="$INSPECTION_OUTPUT" node template/base/universal/.github/actions/vowen/github-release-app-token/mint-app-installation-token.mts
          cat "$INSPECTION_OUTPUT"
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_PR_CLIENT_ID || vars.VOWEN_PR_CLIENT_ID }}
          OWNER: example-org
          REPOSITORIES: vowen
          PERMISSIONS: '{}'
          INSPECT_PERMISSIONS: '1'
          INSPECTION_OUTPUT: \${{ runner.temp }}/app-pr-permissions.json
  discover:
    if: ${defaultBranch} && !inputs.inspect_permissions
    steps:
      - id: code-sign-reader
        uses: ./.github/actions/repo/signing-read-token
        with:
          client-id: \${{ secrets.VOWEN_ACTIONS_CLIENT_ID || vars.VOWEN_ACTIONS_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_ACTIONS_APP_PRIVATE_KEY }}
          repository: code-sign
      - id: code-sign-draft-reader
        uses: ./.github/actions/vowen/github-release-app-token
        with:
          client-id: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          owner: example-org
          repositories: code-sign
      - id: dispatcher
        shell: bash
        run: node .github/actions/vowen/github-release-app-token/mint-app-installation-token.mts
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          OWNER: example-org
          REPOSITORIES: vowen
          PERMISSIONS: '{"contents":"write"}'
          GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-release-app-token
      - run: pnpm run signing:broker
        env:
          GH_TOKEN: \${{ github.token }}
          SIGNING_DISPATCH_TOKEN: \${{ steps.dispatcher.outputs.token }}
          SIGNING_DRAFT_READ_TOKEN_CODE_SIGN: \${{ steps.code-sign-draft-reader.outputs.token }}
          SIGNING_READ_TOKEN_CODE_SIGN: \${{ steps.code-sign-reader.outputs.token }}
`
}

describe('findExcessiveAppTokenUses', () => {
  it('flags invalid YAML only for token-related files or content', () => {
    assert.deepEqual(
      findExcessiveAppTokenUses('key: [unclosed', '.github/workflows/ci.yml'),
      [],
    )
    assert.deepEqual(
      findExcessiveAppTokenUses(
        'run: mint-app-installation-token.mjs\nkey: [unclosed',
        '.github/workflows/ci.yml',
      ),
      [{ line: 1, reason: 'Token configuration must be valid YAML.' }],
    )
    assert.deepEqual(
      findExcessiveAppTokenUses(
        'uses: ./github-pr-app-token/action.yml\nkey: [unclosed',
        '.github/workflows/ci.yml',
      ),
      [{ line: 1, reason: 'Token configuration must be valid YAML.' }],
    )
    assert.deepEqual(
      findExcessiveAppTokenUses(
        'key: [unclosed',
        '.github/actions/vowen/github-release-app-token/action.yml',
      ),
      [{ line: 1, reason: 'Token configuration must be valid YAML.' }],
    )
  })

  it('validates canonical Bot token action definitions and reports malformed definitions', () => {
    assert.deepEqual(
      findExcessiveAppTokenUses(
        validCanonicalActionYaml('{"contents":"write"}'),
        '.github/actions/vowen/github-release-app-token/action.yml',
      ),
      [],
    )
    assert.deepEqual(
      findExcessiveAppTokenUses(
        validCanonicalActionYaml(
          '{"contents":"read","issues":"write","pull_requests":"write"}',
        ),
        'template/base/universal/.github/actions/vowen/github-pr-app-token/action.yml',
      ),
      [],
    )

    assert.deepEqual(
      findExcessiveAppTokenUses(
        '- just-a-list',
        '.github/actions/vowen/github-release-app-token/action.yml',
      ),
      [{ line: 1, reason: 'Bot token actions must be YAML maps.' }],
    )

    const badAction = `inputs:
  repositories:
    required: false
    default: repo
  permissions:
    required: false
runs:
  using: composite
  steps:
    - id: app-token
      shell: bash
      run: node "\${GITHUB_ACTION_PATH}/mint-app-installation-token.mjs"
      env:
        APP_PRIVATE_KEY: wrong
        CLIENT_ID: wrong
        GITHUB_ACTION_PATH: wrong
        OWNER: wrong
        PERMISSIONS: '{"contents":"read"}'
        REPOSITORIES: wrong
    - run: echo extra
`
    const findings = findExcessiveAppTokenUses(
      badAction,
      '.github/actions/vowen/github-release-app-token/action.yml',
    )
    const reasons = findings.map(f => f.reason)
    assert.ok(
      reasons.includes(
        'Bot token actions must require repositories and must not define a repository default.',
      ),
    )
    assert.ok(
      reasons.includes('Bot actions must not accept permission overrides.'),
    )
    assert.ok(
      reasons.includes(
        'Canonical Bot token actions must contain one literal canonical minter step and no alternate token path.',
      ),
    )
    assert.ok(
      reasons.includes(
        'Use literal role permissions: Release writes repository content; PR writes issues and pull requests.',
      ),
    )
    assert.ok(
      reasons.includes(
        'Canonical Bot token minters must read the required repositories input.',
      ),
    )
    assert.ok(
      reasons.includes(
        'Canonical Bot token minters must read their exact client-id and private-key inputs.',
      ),
    )
    assert.ok(
      reasons.includes(
        'Canonical Bot token minters must use only the approved literal environment bindings.',
      ),
    )

    const missingEnvFindings = findExcessiveAppTokenUses(
      `inputs:
  repositories:
    required: true
runs:
  using: composite
  steps:
    - id: app-token
      shell: bash
      run: node "\${GITHUB_ACTION_PATH}/mint-app-installation-token.mjs"
`,
      '.github/actions/vowen/github-pr-app-token/action.yml',
    )
    assert.ok(missingEnvFindings.length >= 4)
  })

  it('validates action callers, aliases, credential families, and signing action callers', () => {
    const validWorkflow = `x-shared-with: &shared_with
  client-id: \${{ secrets.VOWEN_PR_CLIENT_ID || vars.VOWEN_PR_CLIENT_ID }}
  private-key: \${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}
  repositories: vowen
jobs:
  build:
    steps:
      - uses: 123
      - uses: actions/checkout@v4
      - uses: ./.github/actions/vowen/github-pr-app-token
        with: *shared_with
      - uses: ./.github/actions/vowen/github-pr-app-token
        with: *shared_with
      - run: echo ok
`
    assert.deepEqual(
      findExcessiveAppTokenUses(validWorkflow, '.github/workflows/ci.yml'),
      [],
    )

    const cyclicAliasYaml = `a: &cycle
  nested: *cycle
  uses: actions/checkout@v4
`
    assert.deepEqual(
      findExcessiveAppTokenUses(cyclicAliasYaml, '.github/workflows/ci.yml'),
      [],
    )

    const invalidCalls = `jobs:
  test:
    steps:
      - uses: ./custom/github-pr-app-token
      - uses: ./.github/actions/vowen/github-pr-app-token
      - uses: ./.github/actions/vowen/github-issue-app-token
        with:
          permissions: '{"issues":"write"}'
          repositories: '   '
          client-id: \${{ secrets.VOWEN_RELEASE_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
      - uses: ./.github/actions/vowen/github-maintenance-app-token
        with:
          repositories: vowen
          client-id: \${{ secrets.VOWEN_PR_CLIENT_ID }}
          private-key: \${{ secrets.VOWEN_PR_APP_PRIVATE_KEY }}
      - uses: ./.github/actions/repo/signing-read-token
        with:
          repository: wrong
      - uses: ./.github/actions/vowen/github-release-app-token
        with:
          repositories: wrong
`
    const callReasons = findExcessiveAppTokenUses(
      invalidCalls,
      '.github/workflows/verify-apple-signing.yml',
    ).map(f => f.reason)
    assert.ok(
      callReasons.includes('Use a canonical local Bot token action path.'),
    )
    assert.ok(
      callReasons.includes(
        'Bot token callers must pass credentials and an explicit repository scope.',
      ),
    )
    assert.ok(
      callReasons.includes('Bot actions must not accept permission overrides.'),
    )
    assert.ok(
      callReasons.includes(
        'Bot token callers must pass a non-blank repository scope.',
      ),
    )
    assert.ok(
      callReasons.includes(
        'Use the PR App credential family for this token action.',
      ),
    )
    assert.ok(
      callReasons.includes(
        'Use the Release App credential family for this token action.',
      ),
    )
    assert.ok(
      callReasons.includes(
        'Signing read actions must use the Actions App credentials and one fixed repository scope.',
      ),
    )
    assert.ok(
      callReasons.includes(
        'Signing draft inspection tokens must stay scoped to the exact approved producer repository.',
      ),
    )
  })

  it('allows approved signing workflows, direct signing minter, and direct release producer', () => {
    assert.deepEqual(
      findExcessiveAppTokenUses(
        validRequestSigningWorkflow(),
        '.github/workflows/request-apple-signing.yml',
      ),
      [],
    )

    const directReleaseWorkflow = `jobs:
  release:
    steps:
      - if: \${{ steps.content-trust.outputs.trusted == 'true' }}
        run: node "$GITHUB_ACTION_PATH/mint-app-installation-token.mjs"
        env:
          APP_PRIVATE_KEY: \${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}
          CLIENT_ID: \${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}
          GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-release-app-token
          OWNER: \${{ github.repository_owner }}
          PERMISSIONS: '{"actions":"write","contents":"read"}'
          REPOSITORIES: \${{ github.event.repository.name }}
`
    assert.deepEqual(
      findExcessiveAppTokenUses(
        directReleaseWorkflow,
        '.github/workflows/release.yml',
      ),
      [],
    )
    assert.deepEqual(
      findExcessiveAppTokenUses(
        directReleaseWorkflow.replace(
          'env:\n',
          'env:\n          [1, 2]: ignored\n',
        ),
        '.github/workflows/release.yml',
      ),
      [
        {
          line: 4,
          reason:
            'Use literal role permissions: Release writes repository content; PR writes issues and pull requests.',
        },
      ],
    )
    assert.deepEqual(
      findExcessiveAppTokenUses(
        `jobs:\n  release:\n    steps:\n      - run: node "$GITHUB_ACTION_PATH/mint-app-installation-token.mjs"\n`,
        '.github/workflows/release.yml',
      ),
      [
        {
          line: 4,
          reason:
            'Use literal role permissions: Release writes repository content; PR writes issues and pull requests.',
        },
      ],
    )

    const directSigningSource = `runs:
  using: composite
  steps:
    - id: source
      shell: bash
      run: node .github/actions/vowen/github-payload-app-token/mint-app-installation-token.mts
      env:
        APP_PRIVATE_KEY: \${{ inputs.private-key }}
        CLIENT_ID: \${{ inputs.client-id }}
        OWNER: example-org
        REPOSITORIES: code-sign
        PERMISSIONS: '{"contents":"read"}'
        GITHUB_ACTION_PATH: \${{ github.workspace }}/.github/actions/vowen/github-payload-app-token
`
    assert.deepEqual(
      findExcessiveAppTokenUses(
        directSigningSource,
        '.github/actions/repo/signing-source-token/action.yml',
      ),
      [],
    )

    assert.deepEqual(
      findExcessiveAppTokenUses(
        `runs:\n  using: composite\n  steps:\n    - run: node mint-app-installation-token.mjs\n`,
        '.github/actions/repo/signing-read-token/action.yml',
      ),
      [
        {
          line: 4,
          reason:
            'The signing Actions reader must keep its fixed repository scope and read-only permissions.',
        },
      ],
    )
  })
})

describe('findUnscopedAppTokenUses', () => {
  it('flags unscoped minter steps and skips comments, scoped steps, and inspection steps', () => {
    const yaml = [
      'jobs:',
      '  demo:',
      '    steps:',
      '      # node mint-app-installation-token.mjs',
      '      - name: scoped',
      '        run: node mint-app-installation-token.mjs',
      `        env:`,
      `          PERMISSIONS: '{"contents":"read"}'`,
      '      - name: blank-permissions',
      '        env:',
      "          PERMISSIONS: '{}'",
      '',
      '        run: node mint-app-installation-token.mjs',
      '      - name: missing-permissions-at-eof',
      '        run: node mint-app-installation-token.mjs',
    ].join('\n')

    assert.deepEqual(findUnscopedAppTokenUses(yaml), [
      { line: 9 },
      { line: 14 },
    ])

    assert.deepEqual(
      findUnscopedAppTokenUses(
        validRequestSigningWorkflow(),
        '.github/workflows/request-apple-signing.yml',
      ),
      [],
    )
    assert.deepEqual(
      findUnscopedAppTokenUses(
        'jobs: [broken\n  - run: node mint-app-installation-token.mjs\n',
        '.github/workflows/request-apple-signing.yml',
      ),
      [{ line: 2 }],
    )
  })
})

describe('collectYamlFiles and runCheck', () => {
  it('collects YAML recursively, skips missing dirs and broken symlinks', t => {
    const root = createTempRepo(t)
    assert.deepEqual(collectYamlFiles(path.join(root, 'missing')), [])

    const scanDir = path.join(root, 'scan')
    writeRepoFile(root, 'scan/a.yml', 'a: 1\n')
    writeRepoFile(root, 'scan/sub/b.yaml', 'b: 2\n')
    writeRepoFile(root, 'scan/sub/ignore.txt', 'ignored\n')
    symlinkSync(
      path.join(root, 'does-not-exist'),
      path.join(scanDir, 'broken.yml'),
    )

    assert.deepEqual(collectYamlFiles(scanDir).toSorted(), [
      path.join(scanDir, 'a.yml'),
      path.join(scanDir, 'sub/b.yaml'),
    ])
  })

  it('returns 0 for clean repo trees and skips non-.github template files', t => {
    const root = createTempRepo(t)
    writeRepoFile(
      root,
      '.github/workflows/ok.yml',
      'jobs:\n  ok:\n    steps:\n      - run: echo hi\n',
    )
    writeRepoFile(
      root,
      'template/non-github/bad.yml',
      'jobs:\n  x:\n    steps:\n      - run: node mint-app-installation-token.mjs\n',
    )
    writeRepoFile(
      root,
      'template/base/universal/.github/actions/vowen/github-release-app-token/action.yml',
      validCanonicalActionYaml('{"contents":"write"}'),
    )

    assert.equal(runCheck(root), 0)
  })

  it('logs findings to stderr and returns 1 when unscoped or excessive tokens exist', t => {
    const root = createTempRepo(t)
    writeRepoFile(
      root,
      '.github/workflows/bad.yml',
      'jobs:\n  bad:\n    steps:\n      - run: node mint-app-installation-token.mjs\n',
    )

    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    assert.equal(runCheck(root), 1)
    const output = stderrChunks.join('')
    assert.match(output, /\[app-tokens-are-scoped\]/u)
    assert.match(output, /\.github\/workflows\/bad\.yml:4/u)
    assert.match(output, /Use literal role permissions/u)
  })
})

describe('main and CLI entrypoint', () => {
  it('main sets process.exitCode from runCheck(REPO_ROOT)', t => {
    const previousExitCode = process.exitCode
    t.after(() => {
      process.exitCode = previousExitCode
    })
    main()
    assert.equal(process.exitCode, 0)
  })

  it('CLI entrypoint executes runMain in an isolated repo via registerHooks', t => {
    const dir = createTempRepo(t)
    const fakeRepo = path.join(dir, 'repo')
    const hooksPath = path.join(dir, 'hooks.mjs')

    writeRepoFile(
      fakeRepo,
      '.github/workflows/ok.yml',
      'jobs:\n  ok:\n    steps:\n      - run: echo ok\n',
    )
    writeFileSync(
      hooksPath,
      `import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/paths/runtime.mts')) {
      const original = readFileSync(new URL(url), 'utf8')
      return {
        format: 'module-typescript',
        shortCircuit: true,
        source: original.replace(
          'export const REPO_ROOT = resolveRepoRoot()',
          'export const REPO_ROOT = process.env.TEST_FAKE_REPO_ROOT',
        ),
      }
    }
    return nextLoad(url, context)
  },
})
`,
      'utf8',
    )

    const passRes = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(hooksPath).href, SCRIPT_PATH],
      {
        encoding: 'utf8',
        env: { ...process.env, TEST_FAKE_REPO_ROOT: fakeRepo },
      },
    )
    assert.equal(passRes.status, 0, passRes.stderr)

    const descRes = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(descRes.status, 0)
    assert.match(descRes.stdout, /GitHub App token minter/u)
  })
})

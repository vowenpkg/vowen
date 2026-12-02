import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CargoOrigin,
  collectIssues,
  GhArchiveOrigin,
  GhAssetOrigin,
  GitOrigin,
  isCargoOrigin,
  isGhArchiveOrigin,
  isGhAssetOrigin,
  isGitOrigin,
  isManagerOrigin,
  isNodeDistOrigin,
  isNpmOrigin,
  isPypiOrigin,
  isSystemOrigin,
  ManagerOrigin,
  NativeOrigin,
  NodeDistOrigin,
  NpmOrigin,
  parseToolsConfig,
  PypiOrigin,
  SystemOrigin,
  ToolsConfig,
} from '../../../../.vowen/scripts/lib/external-tools-schema.mts'
import type { ToolEntryType } from '../../../../.vowen/scripts/lib/external-tools-schema.mts'
import { validateSchema } from '../../../../.vowen/scripts/lib/schema-validate.mts'

const PLATFORMS = {
  'darwin-arm64': {
    asset: 'tool-darwin-arm64.tar.gz',
    integrity: 'sha256-aaa',
  },
}

const VALID_MISE_POLICY = {
  autoInstall: false,
  autoUpdate: false,
  execAutoInstall: false,
  idiomaticVersionFileEnableTools: ['node', 'rust', 'go'],
  locked: true,
  notFoundAutoInstall: false,
  notFoundSystemFallback: false,
  paranoid: true,
  registryFloating: false,
  safe: true,
  useVersionsHost: false,
  useVersionsHostTrack: false,
}

test('origin variant schemas and type guards discriminate each origin cleanly', () => {
  const managerEntry: ToolEntryType = {
    origin: 'manager',
    manager: 'rustup',
    version: '1.84.0',
  }
  const cargoEntry: ToolEntryType = {
    origin: 'cargo',
    crate: 'cargo-audit',
    binary: 'cargo-audit',
    version: '0.21.0',
  }
  const npmEntry: ToolEntryType = {
    origin: 'npm',
    version: '2.0.0',
    integrity: 'sha512-abc',
  }
  const nativeEntry: ToolEntryType = {
    origin: 'native',
    repository: 'claude',
    version: '1.0.0',
    platforms: PLATFORMS,
  }
  const pypiEntry: ToolEntryType = {
    origin: 'pypi',
    version: '3.1.0',
    checksums: { 'pkg-3.1.0-py3-none-any.whl': 'deadbeef' },
  }
  const ghAssetEntry: ToolEntryType = {
    origin: 'gh-asset',
    repository: 'github:owner/repo',
    tag: 'v1.0.0',
    platforms: PLATFORMS,
  }
  const ghArchiveEntry: ToolEntryType = {
    origin: 'gh-archive',
    repository: 'github:owner/repo',
    tag: 'v1.0.0',
  }
  const gitEntry: ToolEntryType = {
    origin: 'git',
    repository: 'https://github.com/owner/repo.git',
    ref: 'v1.0.0',
    sha: '0123456789abcdef',
    submodule: {
      path: 'vendor/sub',
      shallow: true,
      sparse: ['src'],
      verify: 'src/lib.rs',
    },
  }
  const nodeDistEntry: ToolEntryType = {
    origin: 'node-dist',
    platforms: PLATFORMS,
    version: '24.0.0',
    chromeVersionExclusions: [{ version: '1.2.3.4-5', reason: 'broken abi' }],
  }
  const systemEntry: ToolEntryType = {
    origin: 'system',
    version: '2.40.0',
  }

  assert.equal(validateSchema(ManagerOrigin, managerEntry).ok, true)
  assert.equal(validateSchema(CargoOrigin, cargoEntry).ok, true)
  assert.equal(validateSchema(NpmOrigin, npmEntry).ok, true)
  assert.equal(validateSchema(NativeOrigin, nativeEntry).ok, true)
  assert.equal(validateSchema(PypiOrigin, pypiEntry).ok, true)
  assert.equal(validateSchema(GhAssetOrigin, ghAssetEntry).ok, true)
  assert.equal(validateSchema(GhArchiveOrigin, ghArchiveEntry).ok, true)
  assert.equal(validateSchema(GitOrigin, gitEntry).ok, true)
  assert.equal(validateSchema(NodeDistOrigin, nodeDistEntry).ok, true)
  assert.equal(validateSchema(SystemOrigin, systemEntry).ok, true)

  assert.equal(isManagerOrigin(managerEntry), true)
  assert.equal(isManagerOrigin(cargoEntry), false)
  assert.equal(isCargoOrigin(cargoEntry), true)
  assert.equal(isCargoOrigin(npmEntry), false)
  assert.equal(isNpmOrigin(npmEntry), true)
  assert.equal(isNpmOrigin(pypiEntry), false)
  assert.equal(isPypiOrigin(pypiEntry), true)
  assert.equal(isPypiOrigin(ghAssetEntry), false)
  assert.equal(isGhAssetOrigin(ghAssetEntry), true)
  assert.equal(isGhAssetOrigin(ghArchiveEntry), false)
  assert.equal(isGhArchiveOrigin(ghArchiveEntry), true)
  assert.equal(isGhArchiveOrigin(gitEntry), false)
  assert.equal(isGitOrigin(gitEntry), true)
  assert.equal(isGitOrigin(nodeDistEntry), false)
  assert.equal(isNodeDistOrigin(nodeDistEntry), true)
  assert.equal(isNodeDistOrigin(systemEntry), false)
  assert.equal(isSystemOrigin(systemEntry), true)
  assert.equal(isSystemOrigin(managerEntry), false)
})

test('GhAssetOrigin enforces archiveLayout preserve vs default requiredFiles rules', () => {
  assert.equal(
    validateSchema(GhAssetOrigin, {
      origin: 'gh-asset',
      repository: 'github:owner/repo',
      tag: 'v1.0.0',
      archiveLayout: 'preserve',
      platforms: {
        'darwin-arm64': {
          ...PLATFORMS['darwin-arm64'],
          requiredFiles: ['bin/tool'],
        },
      },
    }).ok,
    true,
  )

  assert.equal(
    validateSchema(GhAssetOrigin, {
      origin: 'gh-asset',
      repository: 'github:owner/repo',
      tag: 'v1.0.0',
      platforms: {
        'darwin-arm64': {
          ...PLATFORMS['darwin-arm64'],
          requiredFiles: ['bin/tool'],
        },
      },
    }).ok,
    false,
  )
})

test('parseToolsConfig parses valid configs and throws on schema or mise placement errors', () => {
  const validConfig = {
    $schema: 'https://example.com/external-tools-schema.json',
    description: 'sample tools',
    tools: {
      git: {
        origin: 'system',
        version: '2.40.0',
      },
      mise: {
        origin: 'gh-asset',
        binaryName: 'mise',
        repository: 'github:jdx/mise',
        tag: 'v2026.1.0',
        misePolicy: VALID_MISE_POLICY,
        platforms: PLATFORMS,
      },
    },
  }

  const parsed = parseToolsConfig(validConfig)
  assert.equal(parsed.tools['git']?.origin, 'system')
  assert.equal(parsed.tools['mise']?.origin, 'gh-asset')

  assert.throws(
    () => parseToolsConfig({ tools: { bad: { origin: 'nope' } } }),
    {
      name: 'TypeError',
    },
  )

  assert.throws(
    () =>
      parseToolsConfig({
        tools: {
          other: {
            origin: 'gh-asset',
            repository: 'github:owner/other',
            tag: 'v1.0.0',
            misePolicy: VALID_MISE_POLICY,
            platforms: PLATFORMS,
          },
        },
      }),
    /\/tools\/other\/misePolicy: misePolicy is reserved for the mise tool entry/,
  )

  assert.throws(
    () =>
      parseToolsConfig({
        tools: {
          mise: {
            origin: 'gh-asset',
            binaryName: 'mise',
            repository: 'github:fork/mise',
            tag: 'v1.0.0',
            misePolicy: VALID_MISE_POLICY,
            platforms: PLATFORMS,
          },
        },
      }),
    /\/tools\/mise: mise must use github:jdx\/mise with the required safe locked policy/,
  )
})

test('collectIssues validates ToolsConfig and arbitrary schemas with dotted and root paths', () => {
  assert.deepEqual(
    collectIssues(ToolsConfig, {
      tools: {
        jq: {
          origin: 'gh-asset',
          repository: 'github:jqlang/jq',
          tag: 'jq-1.7',
          platforms: PLATFORMS,
        },
      },
    }),
    [],
  )

  assert.deepEqual(
    collectIssues(SystemOrigin, { origin: 'system', version: '1.0.0' }),
    [],
  )

  const miseIssues = collectIssues(ToolsConfig, {
    tools: {
      mise: {
        origin: 'npm',
        version: '1.0.0',
        integrity: 'sha512-abc',
      },
    },
  })
  assert.equal(miseIssues.length, 1)
  assert.equal(miseIssues[0]!.path, '/tools/mise')

  const rootIssues = collectIssues(ToolsConfig, 'not-an-object')
  assert.equal(rootIssues.length > 0, true)
  assert.equal(rootIssues[0]!.path, '(root)')

  const nestedIssues = collectIssues(SystemOrigin, {
    origin: 'system',
    version: 42,
  })
  assert.equal(nestedIssues.length > 0, true)
  assert.equal(
    nestedIssues.some(i => i.path === 'version'),
    true,
  )
})

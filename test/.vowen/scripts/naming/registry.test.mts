import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type { ArtifactIdentity } from '../../../../.vowen/scripts/naming/artifact.mts'
import {
  renderArtifactContentTag,
  renderPrivateArtifactRepository,
  renderPublicArtifactRepository,
} from '../../../../.vowen/scripts/naming/registry.mts'

const VALID_HASH = 'a'.repeat(64)

describe('renderPublicArtifactRepository', () => {
  test('renders unscoped and scoped public repositories with and without platform', () => {
    assert.equal(
      renderPublicArtifactRepository('My-Org/Vowen.CLI_1', {
        name: 'vowen',
        kind: 'exe',
        platform: 'linux-x64',
      }),
      'my-org/vowen.cli_1/vowen-linux-x64',
    )

    assert.equal(
      renderPublicArtifactRepository(
        'acme/tools',
        { name: 'parser', kind: 'node', platform: 'darwin-arm64' },
        { scope: 'my.scope_1-a' },
      ),
      'acme/tools/my.scope_1-a/parser-darwin-arm64',
    )

    assert.equal(
      renderPublicArtifactRepository(
        'acme/tools',
        { name: 'core', kind: 'wasm' },
        { scope: undefined },
      ),
      'acme/tools/core',
    )
  })

  test('rejects invalid identity, repository, and scope values', () => {
    assert.throws(
      () => renderPublicArtifactRepository('acme/tools', { kind: 'exe' }),
      /Invalid registry identity/,
    )

    assert.throws(
      () =>
        renderPublicArtifactRepository('acme/tools', {
          name: 'BAD',
          kind: 'exe',
        }),
      /Invalid artifact identity/,
    )

    assert.throws(
      () =>
        renderPublicArtifactRepository(
          'acme/tools',
          { name: 'cli', kind: 'exe' },
          { scope: '@acme' },
        ),
      /Invalid registry scope/,
    )

    assert.throws(
      () =>
        renderPublicArtifactRepository(
          'acme/tools',
          { name: 'cli', kind: 'exe' },
          { scope: 'Upper' },
        ),
      /Invalid registry scope/,
    )

    for (const badRepo of [
      'noslash',
      '-bad/repo',
      'owner/',
      'owner/repo/sub',
      'owner/.',
      'owner/..',
      'owner/bad$char',
    ]) {
      assert.throws(
        () =>
          renderPublicArtifactRepository(badRepo, {
            name: 'cli',
            kind: 'exe',
          }),
        /Invalid artifact repository/,
      )
    }
  })
})

describe('renderPrivateArtifactRepository', () => {
  test('renders private repository path with lowercased owner/repo', () => {
    assert.equal(
      renderPrivateArtifactRepository('Acme-Corp/My_Repo', {
        name: 'runner',
        kind: 'bundle',
        platform: 'darwin-arm64',
      }),
      'acme-corp/my_repo/private-runner',
    )
  })

  test('rejects unnamed identity and invalid repository', () => {
    assert.throws(
      () => renderPrivateArtifactRepository('acme/repo', { kind: 'wasm' }),
      /Invalid registry identity/,
    )
    assert.throws(
      () =>
        renderPrivateArtifactRepository('acme/..', {
          name: 'runner',
          kind: 'wasm',
        }),
      /Invalid artifact repository/,
    )
  })
})

describe('renderArtifactContentTag', () => {
  test('renders content tags with and without platformInRepository', () => {
    const exeIdentity: ArtifactIdentity = {
      name: 'cli',
      kind: 'exe',
      platform: 'win32-x64',
    }
    assert.equal(
      renderArtifactContentTag(exeIdentity, VALID_HASH),
      `${VALID_HASH}-win32-x64`,
    )
    assert.equal(
      renderArtifactContentTag(exeIdentity, VALID_HASH, {
        platformInRepository: false,
      }),
      `${VALID_HASH}-win32-x64`,
    )
    assert.equal(
      renderArtifactContentTag(
        { name: 'addon', kind: 'node', platform: 'linux-x64-gnu' },
        VALID_HASH,
        { platformInRepository: true },
      ),
      VALID_HASH,
    )
  })

  test('rejects missing platform, invalid hash, and unnamed identity', () => {
    assert.throws(
      () =>
        renderArtifactContentTag(
          { kind: 'exe', platform: 'linux-x64' },
          VALID_HASH,
        ),
      /Invalid registry identity/,
    )

    assert.throws(
      () => renderArtifactContentTag({ name: 'cli', kind: 'wasm' }, VALID_HASH),
      /Invalid artifact selector/,
    )

    assert.throws(
      () => renderArtifactContentTag({ name: 'cli', kind: 'exe' }, VALID_HASH),
      /Invalid artifact selector/,
    )

    for (const badHash of ['abc', 'A'.repeat(64), `${'a'.repeat(63)}g`]) {
      assert.throws(
        () =>
          renderArtifactContentTag(
            { name: 'cli', kind: 'exe', platform: 'linux-x64' },
            badHash,
          ),
        /Invalid artifact selector/,
      )
    }
  })
})

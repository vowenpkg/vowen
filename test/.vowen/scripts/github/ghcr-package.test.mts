import assert from 'node:assert/strict'
import test from 'node:test'

import {
  GHCR_VERSIONS_PER_PAGE,
  ghcrContainerPackagePath,
  ghcrContainerPackageUrl,
  ghcrContainerSettingsUrl,
  ghcrContainerVersionsPath,
  ghcrOrgPackagesSettingsUrl,
} from '../../../../.vowen/scripts/github/ghcr-package.mts'

test('ghcrContainerPackagePath percent-encodes every slash in nested package names', () => {
  assert.equal(
    ghcrContainerPackagePath('vowen/public/vowen-pack'),
    'vowen%2Fpublic%2Fvowen-pack',
  )
  assert.equal(ghcrContainerPackagePath('simple'), 'simple')
})

test('ghcrContainerVersionsPath builds GitHub Packages versions path with default and custom perPage', () => {
  assert.equal(GHCR_VERSIONS_PER_PAGE, 100)
  assert.equal(
    ghcrContainerVersionsPath('example-org', 'vowen/public/vowen-pack'),
    '/orgs/example-org/packages/container/vowen%2Fpublic%2Fvowen-pack/versions?per_page=100',
  )
  assert.equal(
    ghcrContainerVersionsPath('example-org', 'vowen/public/vowen-pack', 25),
    '/orgs/example-org/packages/container/vowen%2Fpublic%2Fvowen-pack/versions?per_page=25',
  )
})

test('ghcrContainerPackageUrl and ghcrContainerSettingsUrl build canonical package and settings URLs', () => {
  assert.equal(
    ghcrContainerPackageUrl('example-org', 'vowen/public/vowen-pack'),
    'https://github.com/orgs/example-org/packages/container/package/vowen%2Fpublic%2Fvowen-pack',
  )
  assert.equal(
    ghcrContainerPackageUrl('octocat', 'vowen/purl-guard', 'user'),
    'https://github.com/users/octocat/packages/container/package/vowen%2Fpurl-guard',
  )
  assert.equal(
    ghcrContainerSettingsUrl('example-org', 'vowen/public/vowen-pack'),
    'https://github.com/orgs/example-org/packages/container/vowen%2Fpublic%2Fvowen-pack/settings',
  )
  assert.equal(
    ghcrContainerSettingsUrl('octocat', 'vowen/purl-guard', 'user'),
    'https://github.com/users/octocat/packages/container/vowen%2Fpurl-guard/settings',
  )
  assert.equal(
    ghcrOrgPackagesSettingsUrl('vowenpkg'),
    'https://github.com/organizations/vowenpkg/settings/packages',
  )
})

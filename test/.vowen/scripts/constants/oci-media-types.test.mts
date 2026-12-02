import assert from 'node:assert/strict'
import test from 'node:test'

import { OCI_MANIFEST_ACCEPT } from '../../../../.vowen/scripts/constants/oci-media-types.mts'

test('OCI_MANIFEST_ACCEPT joins OCI and Docker manifest/index media types', () => {
  assert.equal(
    OCI_MANIFEST_ACCEPT,
    [
      'application/vnd.oci.image.manifest.v1+json',
      'application/vnd.oci.image.index.v1+json',
      'application/vnd.docker.distribution.manifest.v2+json',
      'application/vnd.docker.distribution.manifest.list.v2+json',
    ].join(', '),
  )
})

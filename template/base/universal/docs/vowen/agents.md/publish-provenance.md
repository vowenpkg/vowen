# Current release source and artifacts

The publish pipeline uses the current version tag to identify the source commit.
It checks the staged and published artifact digests and verifies that the tag
still points to the intended source before finalizing the GitHub release.

Commit the version bump and changelog before publication. Create the version
tag on that commit before packing or uploading. The README prepack routine pins
image and badge links to that tag in the published artifact.

npm and Cargo workflows may generate attestations. The release pipeline does
not verify those attestations. It verifies the exact current source tag, staged
bytes, and published registry bytes. It does not inspect previous releases.

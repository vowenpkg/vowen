# GitHub settings reference

The [schema](github-settings.schema.json) and [example](examples/vowen-governance.json) are reference material. Vowen does not apply or reconcile provider settings. Selecting a catalog utility copies repository-owned files into `scripts/vowen/`; it does not enroll the project in a settings profile.

The example is not a recommended posture for every project. A future settings capability needs its own supported API contract, preview, explicit apply operation, and behavior tests before becoming selectable.

# GitHub settings reference

The [schema](github-settings.schema.json) and [example](examples/vowen-governance.json) are reference material. Vowen does not apply or reconcile provider settings. Selecting a catalog utility copies repository-owned files into `scripts/vowen/`; it does not enroll the project in a settings profile.

The example is not a recommended posture for every project. A future settings capability needs its own supported API contract, preview, explicit apply operation, and behavior tests before becoming selectable.

## Merged pull request branches

Enable **Automatically delete head branches** when setting up a GitHub
repository. GitHub handles cleanup after manual, bot, and auto-merges, subject
to branch protection and fork permissions. Vowen's existing
`.vowen/scripts/lint/github-settings.mts` audit expects `delete_branch_on_merge`
to be `true`. To apply just this default to a repository, run
`gh repo edit OWNER/REPO --delete-branch-on-merge`.

## UI-only governance toggles

GitHub exposes no REST API for disabling **Commit comments** or setting
**Maximum open pull requests per user**. Use `agent-browser` via
`scripts/setup/github-ui-settings.mts`:

```sh
node scripts/setup/github-ui-settings.mts --repos aiahpkg/aiah,aiahpkg/setup-gemma --max-prs 5
```

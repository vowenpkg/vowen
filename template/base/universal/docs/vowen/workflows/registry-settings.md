# Registry settings

Registry settings need their own sweep. A GitHub settings check cannot establish that npm accepts a workflow's publishing identity.
The registry binding must name the deployed repository, workflow filename, and GitHub environment.

## Inspect npm settings

Run the npm settings sweep without `--fix` to inspect existing bindings.

```sh
node .vowen/scripts/registry/npm/settings/sweep.mts @scope/package
node .vowen/scripts/registry/npm/settings/sweep.mts --vowen
```

The vowen selection combines workspace packages, the release subject, and names declared in `release.publishedPackages`.
It needs the vowen checkouts beside Vowen. Explicit package names work without those checkouts.
An authentication failure stops the read. It does not mean that the package has no publisher.

The first migration is `publish-first`. It renames the npm workflow bindings and changes `npm-publish` to `publish:npm`.
It preserves the repository and allowed publishing actions. It does not add a publisher to an unconfigured package.

## Apply and resume a migration

Deploy the renamed workflow and configure its restricted GitHub environment before changing the registry binding.
The sweep reads that workflow from GitHub and checks its environment before revoking a publisher.

```sh
node .vowen/scripts/registry/npm/settings/sweep.mts @scope/package \
  --fix --state /path/to/local/npm-settings-state.json
```

The state file records the source settings, replacement settings, and verified progress.
Keep it until the migration is complete. It contains no authentication token.
The sweep saves the plan before changing settings and saves progress after each verified replacement.
Only one process can write a state file at a time.

After an interrupted run, restore authentication and resume with the same file.

```sh
node .vowen/scripts/registry/npm/settings/sweep.mts \
  --fix --state /path/to/local/npm-settings-state.json
```

Do not add package selectors when resuming. The saved selection is the migration's scope.
The sweep reads completed bindings again. It stops if settings have changed outside the saved plan.
If replacement fails, it tries to restore the recorded source binding when the registry has no binding.
It never overwrites an unexpected concurrent change. An unsuccessful recovery remains an error that needs attention.

An abrupt process exit can leave the state file's `.lock` file.
Confirm that the owning sweep has stopped before removing that lock and resuming.

## Reuse the scripts

Add future naming rules in `.vowen/scripts/registry/npm/settings/migrations.mts`.
Each rule maps known old values to their replacements. Keep unrelated settings and permission grants unchanged.
The `.vowen/scripts/migrations/runner.mts` helper supplies serial execution, verified checkpoints, and resume checks.
Registry adapters supply the live reads and writes. A saved checkpoint never replaces a live verification.

Keep Cargo settings in the Cargo registry flow, `.vowen/scripts/registry/cargo/trusted-publisher.mts`.
Its workflow and environment values must also match the deployed GitHub configuration.
Remove retired bindings and GitHub environments only after all replacement bindings are verified.

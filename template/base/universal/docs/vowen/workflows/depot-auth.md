# Depot authentication

## Container builds in GitHub Actions

Use the member's existing `depot.json` project and its GitHub Actions OIDC trust relationship.
Confirm that the trust relationship permits the repository and workflow before creating another project or requesting access.
The build job needs `id-token: write` to request its short-lived identity token.
Depot exchanges that identity for project access, as described in its [authentication documentation](https://depot.dev/docs/cli/authentication#oidc-trust-relationships).

Install the Depot CLI through the immutable Depot setup action and the member's canonical version pin.
Keel reads that pin from `docker.prebake.pins.depotVersion` in its member configuration.
Run the build through `withSfwChildEnv` to preserve the GitHub OIDC request variables and the merged CA bundle.
Keep the helper active until the child process exits.
Container builds use this authentication from a GitHub-hosted runner.
They do not require a `DEPOT_TOKEN` secret or the Depot Managed Runners application.

Keel enforces the producer contract through `keel-pack-checkouts-are-immutable.mts` and `docker-prebakes-are-valid.mts` in `scripts/repo/check/`.
Offline tests verify that the builder preserves OIDC variables and keeps its CA bundle available until completion.
These checks validate local configuration, not the remote trust relationship.
Verify remote trust with an actual GitHub Actions build that does not reuse an existing image.
A local build using CLI sign-in does not verify GitHub OIDC.

## Runner and browser requirements

Depot container builds and Depot-hosted GitHub runners have separate access requirements.
OIDC authenticates a container build; it does not grant kernel capabilities inside a build step.
Chrome needs permission to create namespaces for its sandbox.
Check those permissions separately from authentication, CPU capacity, and memory.
See the [workflow practices](practices.md#validate-the-workflow-that-will-run) for model activation requirements.

## Browser sign-in

Run `pnpm run depot:auth` to authenticate with `depot login` first.
If `depot` is not installed, the command uses an attended browser bridge task.
If `depot login` fails, resolve that error and retry. The command does not start browser authentication.

The browser path waits up to five minutes. It succeeds only after it verifies an authenticated Depot organization page. The CLI path succeeds when `depot login` exits with code 0. Use `--json` for structured output with the route name.

The bridge observes only `https://depot.dev` and `https://signin.depot.dev`. Results omit query parameters, fragments, credentials, and browser error contents. The task window closes after success, cancellation, timeout, or failure.

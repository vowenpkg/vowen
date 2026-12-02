# Workflow practices

A workflow should verify the revision and artifact it reports. Read the member's committed `.github/workflows/` files to identify its actual triggers, jobs, permissions, and release paths.

## Keep local and hosted checks comparable

Use the vowen setup and install steps before invoking shared runners. Preserve the dependency lockfile and required toolchain. The [setup guide](../development/setup.md) explains why shared files may need restoration after checkout.

Record the revision, runtime, selected suites, and effective configuration with results. Compare test inventories as well as exit codes when local and CI behavior differs. Slower hosted hardware can explain a timing difference, but it does not establish which phase caused it.

Keep logs and diagnostic artifacts when a job fails or times out. A successful subset is not evidence that the complete workflow passed. Follow the [coverage guidance](../testing/coverage.md) when combining lanes and shards.

## Apply the relevant jobs

A JavaScript package, native binary, GitHub Action, and extension can require different build and publication jobs. Generate or update jobs from the member's declared build channels and capabilities. Do not infer a publish channel merely from the presence of a language manifest.

Recurring maintenance may include dependency updates, fuzzing, and workflow-run pruning. These jobs have different scopes from pull-request validation and release jobs. Check their committed schedules and permissions rather than copying a schedule into prose.

Settings sweeps use a local developer's GitHub account. They do not run in hosted workflows or require expanded PR or Release App permissions.
A developer can dispatch the remote job sweep through `gh`. Follow the [developer maintenance rules](../agents.md/github-token-limitations.md#developer-maintenance-and-bot-permissions) for every privileged maintenance operation.

From the target checkout, `gh workflow run sweep-jobs.yml` dispatches its job sweep. Add `--repo <owner>/<repo>` to select another repository.
The workflow uses its declared job permissions. Dispatch does not transfer the developer's token into the job.

Vowen workflow changes belong in the canonical template or conditional source. Member-owned steps belong in their documented extension points. Keep third-party actions pinned according to the [immutable-reference rules](../agents.md/immutable-references.md), and follow the [shared-workflow rules](../agents.md/shared-workflow-sync.md).

## Cancel superseded CodeQL runs

Set `github.codeql: true` in the member configuration to deliver the conditional workflow. This declares vowen-managed CodeQL scanning intent.
Absent or false disables managed delivery. Cleanup removes managed copies; an existing custom workflow without managed ownership remains untouched.
The configuration does not change GitHub's default or advanced setup. An authenticated local administrator performs that transition, without PR or Release App elevation.

The planner reads tracked paths from the event revision without installing dependencies. It uses the shared language inventory and retains every detected language.
Java with Kotlin, Go, and Swift use automatic builds. Swift uses a standard macOS runner; other languages use a standard Ubuntu runner.

Managed default setup remains the vowen baseline. The conditional advanced `scan-codeql.yml` preserves an active default-branch analysis.
It cancels superseded pull-request and non-default-branch analyses. GitHub's default concurrency queue retains only the newest pending run.
The [existing action check](../../../../.vowen/scripts/check/third-party-actions-are-absent.mts) validates its required languages, immutable CodeQL pin, default queries, remote threat model, and result uploads.
The [local posture check](../../../../.vowen/scripts/check/security-posture-matches-law.mts) also requires an active remote workflow and recent successful analyses for every required language.
An invalid advanced workflow requires a workflow repair. The settings fixer does not enable managed setup over it.

Prepare and review the replacement before changing settings. GitHub blocks advanced CodeQL uploads while managed default setup is enabled.

1. Verify the exact CodeQL action revision and its bundled CLI. Keep the seven-day release soak.
2. Allow only the required pinned `github/codeql-action/init` and `github/codeql-action/analyze` references in the repository's selected-actions settings.
3. Push the validated workflow, then disable managed default setup through the signed-in developer's repository administration access.
4. Enable the advanced workflow if GitHub disabled it, then dispatch it on the default branch. Verify all required analyses upload successfully.
5. Restore managed default setup if activation fails. Preserve existing alerts and investigate the failed advanced run before another transition.

The workflow uses its built-in token for content reads, action reads, and security-result uploads. PR and Release App permissions remain unchanged.
Standard private Linux runners provide two CPUs and 8 GB RAM for both `ubuntu-latest` and `ubuntu-24.04`. Changing these labels does not add capacity.
Dependency caching is enabled explicitly. CodeQL manages thread selection and incremental database caching. Preserve query and source coverage when evaluating performance.
See [GitHub's setup transition](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/configure-code-scanning/configuring-advanced-setup-for-code-scanning) and [runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

## Validate the workflow that will run

The weekly odai cache workflow verifies the public GHCR image on a fresh runner. It uses `ODAI_RUNNER` when set and `depot-ubuntu-24.04-4` otherwise.

The odai CI setup checks for Linux x64, four CPUs, and at least 15000 MiB RAM before it uses the image. See [Chrome's hardware requirements](https://developer.chrome.com/docs/ai/get-started#hardware) when choosing producer hardware for model initialization.

Private repositories can receive a smaller default GitHub runner. Select hardware that meets Chrome's requirements and permits its sandbox namespaces.

Declare any selected `ODAI_RUNNER` variable in the vowen Actions inventory. The image contains pinned Chrome Stable, the published odai CLI, and an initialized Gemma profile. Consumers pull an immutable digest from the vowen bundle and require offline inference. Only the shared prebake producer downloads the model.

Container builds use the existing [Depot project and OIDC trust](depot-auth.md#container-builds-in-github-actions). The odai producer also uses a Depot Managed Runner for native model initialization and offline verification. Authentication success does not establish browser sandbox compatibility.

Check YAML and shell syntax through the repository's workflow lint commands. For multiline release notes or pull-request text, write the content to an owned temporary file and pass a file argument such as `--body-file`. Preserve shell quoting so backticks and dollar expressions in prose cannot execute commands.

If a job checks historical product source with current vowen tooling, verify the tooling identity after the final install step. Lifecycle hooks can restore an older payload over a newer overlay. Record both source and tooling revisions so the result identifies what actually ran.

## Separate verification from publishing

A green build is evidence for a release, not permission to publish it. Publishing jobs need the intended revision, artifact, destination, version, and authorization. Follow the [publishing guide](publishing.md) for the differences between distribution channels.

Workflow files and local composite actions needed by GitHub must exist in the committed tree. Runtime restoration of other vowen files cannot replace files that GitHub must read before the job starts.

## Limit cache access

Use literal `cache-mode` values. `read` restores, `write` restores and saves, `write-only` saves, and `none` permits neither operation. Job settings override workflow settings. A reusable caller limits the callee's access. The shared `workflow-cache-modes-are-safe` check validates local calls; external callees require separate review.

Use `none` for AI repair and control jobs that do not need caches. ODAI consumers use `read` and require a successful offline inference probe. A missing image fails setup with no model download fallback.

The shared check enforces protected job modes and ODAI readiness before consumers run. Explicit writes require a documented trusted trigger; unknown events and pull requests cannot request writes. Reusable workflows inherit their caller's restrictions. Existing incremental model and fuzz-corpus warmers need both restore and save access.

Mixed CI retains GitHub's trigger defaults where no trusted warmer covers its platform. The pnpm cache key includes operating system and Node major. A Linux-only warmer does not populate Windows or macOS caches.

GitHub documents the modes and trigger defaults in its [dependency caching reference](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching).

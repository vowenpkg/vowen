# broken-hook-detector

At `SessionStart`, this hook checks four paths: the dispatcher loader, portable bundle, library directory, and library manifest.
It reports missing, empty, unreadable, incorrectly typed, or dangling paths with repair commands.
The check uses a fixed number of filesystem operations, regardless of the number of source hooks.
It does not import hooks, start processes, install dependencies, or change files.
Healthy installations produce no notice, including members that carry only the installed bundle.

Dependency notices ask you to finish any active installation before running `pnpm install` from the repository root.
Dispatcher notices direct members to `pnpm run prepare` and source checkouts to `pnpm run build:hook-bundle`.
The dispatcher loader reports bundle load failures independently, including failures that prevent this hook from running.

Full validation runs through the existing build checks:

- `hook-bundle-build-is-clean` builds all dispatcher hooks and rejects unresolved imports, syntax failures, and bundler warnings.
- `dispatch-artifacts-are-rebuilt` checks generated routing and the snapshot blob against the current source.

Filesystem checks do not validate JavaScript contents or each package export.
The build checks and the loader's actual bundle load provide that validation outside this startup check.

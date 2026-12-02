# Detection (run first - drives every later step)

Parse the repo's REALITY, not assumptions. Run the detector:

```bash
node scripts/repo/detect-vowen-member.mts <repo-name|path> --json
```

It emits `{ repoName, packageName, private, hasBin, repo.type, build, capabilities,
antiVowenDeps, antiVowenConfigFiles, hasRolldownConfig, defaultBranch, bundledOutput,
releaseModel }` - every field a pure read. The directory collectors live in
`scripts/repo/workspace-members.mts`. It reads package.json (not regex) and
config-file EXISTENCE (not string-grep - `eslint`/`esbuild`/`biome` appear in vowen rule
text and false-positive a grep). Crucially, `build.from` AND `build.type` come back `null`
with `buildFromAmbiguous: true` - the npm-registry-vs-github-release call and the
js/addon/binary call are NOT inferable, so the detector leaves `build.{from,type}` absent
and sets `buildFromAmbiguous: true` - the flag YOU key on to ASK rather than guess (the
judgment call). `capabilities.cargo` lists the crate dirs from tracked non-fixture
`.rs`/Cargo.toml; it never sets `build.type` (cargo is orthogonal to build).

Detect and record - the marker groups these as `repo` + `build`:

- **repo.type** - `single-package` vs `monorepo`, by COUNTING `packages/*/package.json`
  members. `pnpm-workspace.yaml` presence is NOT the signal (every vowen repo ships one).
  A `packages/` with one member is still monorepo.
- **build.from** - `npm-registry` (published as an npm package) vs `github-release` (raw
  artifacts attached to a GH Release). ASK if ambiguous.
- **build.type** - `js` (plain JS package), `addon` (`.node` native addon), or `binary`
  (a native binary - executable OR wasm module; wasm is a binary format, so it lives under
  `binary`). NOT inferable from Cargo.toml. Examples: vowen-lib/cli/registry = `js`;
  vowen-addon = `addon`; vowen-bin = `binary`; vowen-btm = `github-release` + `binary`.
  Note `build` is orthogonal to `capabilities`: ultrathink builds the acorn Rust parser
  (`cargo` capability) yet publishes a JS package (`build.type: js`).
- **capabilities** - `cargo` when the repo has tracked non-fixture `.rs`/`Cargo.toml`;
  map the trait to its package globs (e.g. `{ cargo: ["packages/*-builder"] }` for a
  builder monorepo, `{ cargo: ["packages/acorn/lang/rust"] }` for a nested crate). These
  are orthogonal to `repo` AND `build` - never conflate.
- **publish identity** - `name` + `private`. A non-private package gets the published-name
  README badge token; a private repo doesn't publish.
- **has bin** - drives a CLI-shaped README Usage section.
- **anti-vowen tooling** - eslint/prettier/biome/esbuild/tsup/jest/mocha/webpack/vite/
  rollup, by dep key + config file. This is the conversion surface.
- **default branch** - `git symbolic-ref refs/remotes/origin/HEAD`, fall back main→master.
- **bundled output** - does it ship a built bundle (publishable + has `build` + emits
  `dist`/`build`)? Drives rolldown-CJS + trim.

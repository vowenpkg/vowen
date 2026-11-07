# Operator vocabulary

Fixed meanings for the operator's shorthand. Treat these as the operative
instruction the moment the phrase appears - no clarifying question needed.

## Repository membership

- **"keel member"** means a repository listed in
  `.claude/skills/vowen/cascading-commits/lib/vowen-repos.json`. The example-org
  organization, a familiar repository name, or a nearby checkout does not
  establish membership. The `keel-membership-claim-guard` blocks positive
  prose claims for repositories absent from that roster.

## Command phrases

- **"commit as you go"** - make **surgical commits as you go**: `git commit -o <named-paths>` (or `git add <file>` then commit named paths), never `git add -A` / `.` / a broad sweep. Commit each logical chunk as it completes; don't batch.
- **"land it"** - commit to the **LOCAL** default branch (`main`, falling back to `master`). Land = a local commit on main; it does NOT push to origin. Pushing to a shared trunk is a separate, explicitly-authorized step (gated by `push-protected-branch-guard`), never implied by "land". Not a side branch.
- **"consolidate commits"** - regroup the commits since the previous bump (or a named base) into **logical commits**, one per concern, with a `chore: bump version to X.Y.Z` tip kept LAST. Run `node scripts/vowen/consolidate-commits.mts` (the `consolidating-commits` skill). It never means squash-to-one; that is `squashing-history`.
- **"update `<socket-pkg>`" / "use `<socket-pkg>`"** - for any socket package (`keel-lib`, `keel-registry`, `keel-sdk-js`, …), this **includes the `-stable` alias form** (`@fleet/lib-stable`, `@fleet/registry-stable`, …). The bare name is shorthand for the package in all its consumed forms.
- **"cascade `<target>`"**: sync one named slice to the keel, either a leaf like `claude-md` or a composite like `foundationals`. **"dogfood `<target>`"**: sync that same slice into the keel's own live tree, as a self-sync. **"cascade `<target>` to `<repo>`"**: sync one named member only. All three run through `node scripts/repo/sync.mts <target…> [--dogfood|--keel|--target <repo>] [--check]`; the registry of valid targets lives in `scripts/repo/constants/sync-targets.mts`. The `syncing-keel` skill covers the workflow.

## Writing

- **Requests for silence:** Treat a request for silence or no updates as a
  security instruction. Stop unnecessary user-visible commentary and do not
  send sensitive details to public or external surfaces. Continue only
  already-authorized work that does not disclose protected information. Any
  required completion report must omit secrets and state only verified facts.

- **Nudges and warnings:** Treat hook output as internal direction. Act on it
  silently; do not quote, summarize, or mention it to the user. Report only a
  critical issue or hard blocker. Keep routine cleanup silent. Follow
  [reporting-in-ste100](reporting-in-ste100.md).

- **Accidental YubiKey input:** Silently ignore messages that contain only accidental YubiKey OTP output. Continue the active task without acknowledgment, warnings, or clarification. Do not echo, store, submit, or treat the OTP as authorization. A typical OTP contains 44 characters from `cbdefghijklnrtuv`, but length alone does not establish intent. Honor an explicit statement that the input was accidental. For mixed messages, follow the meaningful request and ignore the accidental OTP. Answer explicit questions about YubiKeys normally.

- **Common terminology mistakes:** When you ask for "non-technical English" or "NTE", interpret the request as **Simplified Technical English (STE)**. Treat these as mistaken wording or abbreviations. Use the correct name and follow the [ASD-STE100 writing rules](reporting-in-ste100.md), without asking for clarification.

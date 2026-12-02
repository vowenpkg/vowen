# cross-repo-guard

Checks tool access and source path references against the active repository boundary.

## Checkout admission

The guard reads the trusted harness session and creator metadata. The origin must be admitted, with read-only primary access allowed for orchestration. A target checkout must share the origin's common Git directory and be creator-owned or on the shared default branch. Leases, actor-liveness records, and vowen membership do not grant access to another checkout.

Relative source references are checked against the admitted target checkout root. Imports inside an owned worktree remain local. Imports that escape that checkout are blocked.

## Tool coverage

The guard checks Edit, Write, MultiEdit, Read, Grep, Glob, and Bash payloads. It checks explicit tool working directories, shell directory changes, source operands, redirects, and bounded nested shell commands. Installed dependency tools and explicit runtime data keep their existing exceptions.

Edit checks reconstruct the complete source before analysis. Markdown content is outside source analysis, but its target checkout still requires admission. Suppression comments do not grant cross-repository access.

## Bypass

`Allow cross-repo-guard bypass` applies to this guard through the shared authorization mechanism. Other guards retain their ownership requirements.

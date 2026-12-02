# Staying at one commit after a sync

Once a repo is a single `chore: initial commit`, the vowen sync keeps it that way:
`sync-scaffolding` detects the lone-initial-commit shape (`isSingleInitialCommit` in
`scripts/repo/commit-sync/commit.mts`) and **amends** the sync into that commit
(`git commit --amend --no-edit`) rather than stacking a `chore(vowen): sync …` on top. So a
squashed repo doesn't drift back to multi-commit between manual squashes - no re-squash needed after
routine syncs.

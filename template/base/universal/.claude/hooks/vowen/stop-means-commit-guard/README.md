# stop-means-commit-guard

Stop guard that checks the latest human instruction for a stop or pause request. When the current checkout has eligible uncommitted changes, the guard requires completion of the commit before the turn ends.

It counts current-checkout Git state in primary and linked worktrees. Instructions such as “do not stop” do not trigger the pause rule.

`Allow stop-means-commit bypass` permits an explicit exception through the shared bypass protocol.

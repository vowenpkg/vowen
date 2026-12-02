# done-is-done-nudge

Stop nudge. It catches a completion claim that leaves remote CI or an agent
pending. It stays quiet when the user requested agent monitoring or the reply
names more work to do.

The rule reads the latest assistant and user turns. It nudges without blocking
the turn or stopping work that remains in scope.

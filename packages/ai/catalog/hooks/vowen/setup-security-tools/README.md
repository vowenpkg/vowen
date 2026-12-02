# setup-security-tools

This Stop hook checks the latest assistant turn for a Vowen API token rejection.
When it finds a 401, it points to the local token rotation command. It does not
inspect package-manager shims, install tools, or read credential stores.

The hook is fail-open and silent when the transcript is missing, unreadable, or
does not contain a recent token rejection.

# Safe execution and sandbox routing

Choose execution isolation separately from the agent model and from the tool
used to control a browser or desktop. A browser or desktop connector does not,
by itself, sandbox the agent process or commands.

## Current routes

- `vowen-agent-browser` runs its browser process on the host. Its MCP facade is
  read-only; it does not isolate page content or browser bugs from the host.
- `vowen-agent-desktop` reads the host desktop. Its action tools are gated by
  the connector-write rule. Its local macOS VM provider gives a task its own
  guest disk and desktop, but shares the host network and is not a boundary for
  hostile code.
- Delegated Codex commands use Codex's read-only or workspace-write sandbox.
  OpenCode offloads do not get the same sandbox from Vowen today.
- `just-bash` is not a Vowen dependency or an implemented execution backend.
  Treat it as a possible lightweight option, not an available safe-execution
  route.

## Shared task-sandbox contract

The target is one task-scoped sandbox session that can run agent commands,
`agent-browser`, and, when needed, `agent-desktop` in the same environment. Keep
the model router on the host; send only the task workspace and minimum required
inputs into the sandbox. Return bounded output and a patch or named artifacts,
then review them on the host.

Use [Vercel Sandbox](https://vercel.com/docs/sandbox) as the first shared
provider to evaluate. [agent-browser has a Vercel Sandbox adapter](https://agent-browser.dev/next),
and [agent-desktop documents a Vercel Sandbox Linux desktop image](https://agent-browser.dev/desktop/sandboxes/vercel-sandbox)
using Xvfb, D-Bus, and AT-SPI. Vowen does not yet have the shared session
manager that joins those integrations; the current host MCP servers are not
sandboxed. Vercel Sandbox runs remotely, so only use it for a repository or
task with explicit remote-compute opt-in; account for its credentials and
usage-based cost before enabling it by default.

Every session must set network policy explicitly. Vercel Sandbox defaults to
allowing all outbound traffic, so start with egress denied and allow only the
package registries, model endpoints, or target sites needed for the task. Never
copy a home directory, agent credentials, or personal browser profile into the
guest. The sandbox boundary does not authorize external writes; connector writes
still require the exact current-turn authorization phrase.

Use agent-desktop's local macOS VM only when the task needs a macOS guest or a
native GUI. Treat that route as trusted-task isolation unless its network and
host boundaries are strengthened. Consider SmolVM if Vowen needs a local
microVM provider to keep execution and task data off hosted compute; it needs a
Vowen adapter and browser/desktop image before it meets this shared contract.
